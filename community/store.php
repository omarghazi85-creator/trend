<?php
/**
 * Request-only WordPress persistence adapter for community membership.
 * Development-only: not registered, installed, or loaded by the archive plugin.
 * Callers must verify email/identity and authorization before invoking owner methods.
 * Never grant editorial capabilities or expose database records directly.
 */
declare(strict_types=1);
require_once __DIR__ . '/membership.php';

final class ATN_Community_Store {
    private $db;
    private string $table;

    public function __construct($wpdb) {
        $this->db = $wpdb;
        $this->table = $wpdb->prefix . 'atn_community_members';
        if (!preg_match('/^[A-Za-z0-9_]{1,64}$/D', $this->table)) {
            throw new InvalidArgumentException('invalid_table_name');
        }
    }

    // Installation is deliberately separate and must only occur on authorized release.
    // No deletions/reseeding: the permanent number derives from the allocated row ID.
    public function schemaSql(): string {
        return "CREATE TABLE {$this->table} (
            id bigint unsigned NOT NULL AUTO_INCREMENT,
            user_id bigint unsigned NOT NULL,
            country char(2) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            level varchar(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            joined_on date NOT NULL,
            expires_on date NOT NULL,
            suspended tinyint unsigned NOT NULL DEFAULT 0,
            verification_token char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            revision bigint unsigned NOT NULL DEFAULT 1,
            PRIMARY KEY  (id),
            UNIQUE KEY owner_user (user_id),
            UNIQUE KEY verification_token (verification_token)
        ) ENGINE=InnoDB " . $this->db->get_charset_collate() . ";";
    }

    private function read(string $sql, ...$args): ?array {
        $prepared = $this->db->prepare($sql, ...$args);
        if (!is_string($prepared) || $prepared === '') {
            throw new RuntimeException('membership_storage_error');
        }
        $row = $this->db->get_row($prepared, 'ARRAY_A');
        if ($this->db->last_error !== '') {
            throw new RuntimeException('membership_storage_error');
        }
        return $row === null ? null : $row;
    }

    private function ownerId(int $userId): void {
        if ($userId < 1) { throw new InvalidArgumentException('invalid_owner'); }
    }

    private static function validStoredDay($value): bool {
        return is_string($value) &&
            preg_match('/^([0-9]{4})-([0-9]{2})-([0-9]{2})$/D', $value, $parts) === 1 &&
            (int) $parts[1] >= 1000 &&
            checkdate((int) $parts[2], (int) $parts[3], (int) $parts[1]);
    }

    private function hydrate(array $row): array {
        $rawId = $row['id'] ?? null;
        $id = is_int($rawId) || is_string($rawId) ? (string) $rawId : '';
        if (!preg_match('/^[1-9][0-9]{0,17}$/D', $id)) {
            throw new RuntimeException('membership_number_out_of_range');
        }
        // Do not coerce corrupt persistence values into an actionable membership.
        // In particular, null suspension flags and partial numeric revisions
        // must not become false/valid integers before an owner renewal.
        $revision = $row['revision'] ?? null;
        if (!in_array($row['suspended'] ?? null, [0, 1, '0', '1', false, true], true) ||
            !in_array($row['level'] ?? null, ATN_Community_Membership::LEVELS, true) ||
            (!is_int($revision) && (!is_string($revision) || !preg_match('/^[1-9][0-9]{0,15}$/D', $revision))) ||
            filter_var($revision, FILTER_VALIDATE_INT, ['options'=>['min_range'=>1,'max_range'=>9007199254740991]]) === false) {
            throw new RuntimeException('invalid_membership_record');
        }
        // A valid owner and revision do not make a corrupt card identity safe.
        // Validate the complete persisted identity before any owner projection or write.
        if (!is_string($row['country'] ?? null) ||
            !ATN_Community_Membership::validCountry($row['country']) ||
            !is_string($row['verification_token'] ?? null) ||
            !preg_match('/^[a-f0-9]{64}$/D', $row['verification_token']) ||
            !self::validStoredDay($row['joined_on'] ?? null) ||
            !self::validStoredDay($row['expires_on'] ?? null) ||
            !ATN_Community_Membership::hasMinimumTerm($row['joined_on'], $row['expires_on'])) {
            throw new RuntimeException('invalid_membership_record');
        }
        ATN_Community_Membership::assertStoredRevisionState($row);
        return [
            'number' => 'AT-' . str_pad($id, 6, '0', STR_PAD_LEFT),
            'country' => $row['country'],
            'level' => $row['level'],
            'joined_on' => $row['joined_on'],
            'expires_on' => $row['expires_on'],
            'suspended' => (bool) $row['suspended'],
            'verification_token' => $row['verification_token'],
            'revision' => (int) $row['revision'],
        ];
    }

    // Internal owner-only projection; the caller supplies its authenticated user ID.
    public function findForOwner(int $userId): ?array {
        $this->ownerId($userId);
        $row = $this->read("SELECT id,country,level,joined_on,expires_on,suspended,verification_token,revision
            FROM {$this->table} WHERE user_id = %d LIMIT 1", $userId);
        return $row === null ? null : $this->hydrate($row);
    }

    // Email verification is a precondition enforced by the future request adapter.
    // Unique owner constraint and no-op duplicate insert cover simultaneous requests.
    public function issueForVerifiedOwner(int $userId, string $country, string $today): array {
        $this->ownerId($userId);
        $existing = $this->findForOwner($userId);
        if ($existing !== null) { return $existing; }
        // The number is allocated by the database, not accepted from the requester.
        $m = ATN_Community_Membership::issue('AT-000000', $country, $today);
        $sql = $this->db->prepare("INSERT INTO {$this->table}
            (user_id,country,level,joined_on,expires_on,suspended,verification_token,revision)
            VALUES (%d,%s,%s,%s,%s,0,%s,1)
            ON DUPLICATE KEY UPDATE id = id",
            $userId,$m['country'],$m['level'],$m['joined_on'],$m['expires_on'],$m['verification_token']);
        if (!is_string($sql) || $sql === '' || $this->db->query($sql) === false) {
            throw new RuntimeException('membership_storage_error');
        }
        // A collision on the token must not return another owner's record.
        $issued = $this->findForOwner($userId);
        if ($issued === null) { throw new RuntimeException('membership_allocation_failed'); }
        return $issued;
    }

    public function renewForOwner(int $userId, string $today, int $expectedRevision): array {
        $m = $this->findForOwner($userId);
        if ($m === null) { throw new DomainException('membership_not_found'); }
        $renewed = ATN_Community_Membership::renew($m, $today, $expectedRevision);
        // Atomic compare-and-swap, scoped to the authenticated owner and active permission.
        $changed = $this->db->update($this->table,
            ['expires_on'=>$renewed['expires_on'], 'revision'=>$renewed['revision']],
            ['user_id'=>$userId, 'revision'=>$expectedRevision, 'suspended'=>0],
            ['%s','%d'], ['%d','%d','%d']);
        if ($changed === false) { throw new RuntimeException('membership_storage_error'); }
        if ($changed !== 1) { throw new DomainException('stale_revision'); }
        return $renewed;
    }

    // Select revision for integrity validation only; never return it publicly.
    // No owner data or token is selected by the public verification query.
    public function publicByToken(string $token, string $today): ?array {
        if (!preg_match('/^[a-f0-9]{64}$/D', $token)) { return null; }
        $row = $this->read("SELECT level,joined_on,expires_on,suspended,revision FROM {$this->table}
            WHERE verification_token = %s LIMIT 1", $token);
        if ($row === null) { return null; }
        ATN_Community_Membership::assertStoredRevisionState($row);
        return ATN_Community_Membership::publicProjection($row, $today);
    }
}
