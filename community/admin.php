<?php
/**
 * Development-only administrator membership decisions and atomic audit history.
 * No hooks, installation, roles, scheduled tasks or public endpoints.
 * Use a dedicated request transaction on InnoDB tables; never nest this
 * operation inside another transaction. Install schema only at approved launch.
 */
declare(strict_types=1);
require_once __DIR__ . '/membership.php';

final class ATN_Community_Admin {
    private $db;
    private string $members;
    private string $audit;
    private $authorizedActor;
    private $csrf;
    private $clock;

    public function __construct($wpdb, callable $authorizedActor, callable $csrf, callable $clock) {
        $this->db = $wpdb;
        $this->members = $wpdb->prefix . 'atn_community_members';
        $this->audit = $wpdb->prefix . 'atn_community_audit';
        foreach ([$this->members, $this->audit] as $table) {
            if (!preg_match('/^[A-Za-z0-9_]{1,64}$/D', $table)) {
                throw new InvalidArgumentException('invalid_table_name');
            }
        }
        $this->authorizedActor = $authorizedActor;
        $this->csrf = $csrf;
        $this->clock = $clock;
    }

    // Use only the existing administrator capability, not membership level.
    // This factory does not register a route or give anyone new capabilities.
    public static function wordpress($wpdb, int $now): self {
        return new self($wpdb, static function(): ?int {
            if (!is_user_logged_in() || wp_get_session_token() === '' || !current_user_can('manage_options')) {
                return null;
            }
            return (int) get_current_user_id();
        }, static fn(string $nonce): bool => wp_verify_nonce($nonce, 'atn_community_admin_decision') !== false,
            static fn(): int => $now);
    }

    public function schemaSql(): string {
        return "CREATE TABLE {$this->audit} (
            id bigint unsigned NOT NULL AUTO_INCREMENT,
            member_id bigint unsigned NOT NULL,
            actor_user_id bigint unsigned NOT NULL,
            old_level varchar(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            new_level varchar(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            old_suspended tinyint unsigned NOT NULL,
            new_suspended tinyint unsigned NOT NULL,
            revision bigint unsigned NOT NULL,
            changed_at datetime NOT NULL,
            PRIMARY KEY  (id),
            UNIQUE KEY member_revision (member_id,revision)
        ) ENGINE=InnoDB " . $this->db->get_charset_collate() . ";";
    }

    private function command(string $sql): void {
        if ($this->db->query($sql) === false) { throw new RuntimeException('membership_storage_error'); }
    }

    // Deliberate human decision: level change, suspension or reactivation.
    // Expected revision prevents stale admin decisions and racing owner renewals.
    // Neither a successful decision nor any membership level grants WP roles.
    public function decide(string $method, string $nonce, string $number, int $revision,
        string $action, ?string $level = null): array {
        if ($method !== 'POST') { throw new DomainException('method_not_allowed'); }
        $actor = ($this->authorizedActor)();
        if (!is_int($actor) || $actor < 1 || $actor > 9007199254740991) {
            throw new DomainException('administrator_required');
        }
        if ($nonce === '' || strlen($nonce) > 256 || ($this->csrf)($nonce) !== true) {
            throw new DomainException('invalid_csrf');
        }
        if (!preg_match('/^AT-[0-9]{6,18}$/D', $number) || $revision < 1 || $revision > 9007199254740991) {
            throw new InvalidArgumentException('invalid_membership_identity');
        }
        // Bind numeric IDs as exact integers, never as quoted strings or floats.
        // Reject a platform overflow before querying (18 digits fit on 64-bit PHP).
        $id = ltrim(substr($number, 3), '0');
        if ($id === '' || (string) (int) $id !== $id || 'AT-' . str_pad($id, 6, '0', STR_PAD_LEFT) !== $number) {
            throw new InvalidArgumentException('invalid_membership_identity');
        }
        if (!in_array($action, ['level','suspend','reactivate'], true) ||
            ($action === 'level' ? !in_array($level, ATN_Community_Membership::LEVELS, true) : $level !== null)) {
            throw new InvalidArgumentException('invalid_admin_decision');
        }
        $now = ($this->clock)();
        if (!is_int($now) || $now < 1) { throw new RuntimeException('invalid_clock'); }
        $this->command('START TRANSACTION');
        try {
            $sql = $this->db->prepare("SELECT level,joined_on,expires_on,suspended,revision FROM {$this->members}
                WHERE id = %d LIMIT 1 FOR UPDATE", $id);
            if (!is_string($sql) || $sql === '') { throw new RuntimeException('membership_storage_error'); }
            $row = $this->db->get_row($sql, 'ARRAY_A');
            if ($this->db->last_error !== '') { throw new RuntimeException('membership_storage_error'); }
            if ($row === null) { throw new DomainException('membership_not_found'); }
            // The owner adapter and browser share the safe integer ceiling.
            // Reject partial numeric strings and corrupt stored values before CAS.
            $raw = $row['revision'] ?? null;
            if ((!is_int($raw) && (!is_string($raw) || !preg_match('/^[1-9][0-9]{0,15}$/D', $raw))) ||
                filter_var($raw, FILTER_VALIDATE_INT, ['options'=>['min_range'=>1,'max_range'=>9007199254740991]]) === false) {
                throw new RuntimeException('membership_storage_error');
            }
            if ((int) $raw !== $revision) { throw new DomainException('stale_revision'); }
            if (!in_array($row['level'] ?? null, ATN_Community_Membership::LEVELS, true) ||
                !in_array($row['suspended'] ?? null, [0, 1, '0', '1', false, true], true)) {
                throw new RuntimeException('membership_storage_error');
            }
            // Match the owner and public validity rules while the row is locked.
            // Expired and suspended memberships remain administratively manageable;
            // inconsistent dates or corrupt flags must never be written or audited.
            $today = (new DateTimeImmutable('@' . $now))
                ->setTimezone(new DateTimeZone('Asia/Riyadh'))->format('Y-m-d');
            try {
                ATN_Community_Membership::assertStoredRevisionState($row);
                ATN_Community_Membership::status($row, $today);
            } catch (InvalidArgumentException | RuntimeException $e) {
                throw new RuntimeException('membership_storage_error');
            }
            $oldLevel = $row['level'];
            $oldSuspended = (int) $row['suspended'];
            $newLevel = $action === 'level' ? $level : $oldLevel;
            $newSuspended = $action === 'suspend' ? 1 : ($action === 'reactivate' ? 0 : $oldSuspended);
            $changed = $oldLevel !== $newLevel || $oldSuspended !== $newSuspended;
            // A no-op remains valid at the ceiling; a mutation must not persist
            // an integer which the browser cannot round-trip exactly.
            if ($changed && $revision >= 9007199254740991) {
                throw new DomainException('membership_revision_out_of_range');
            }
            $next = $revision + (int) $changed;
            if ($changed) {
                $result = $this->db->update($this->members,
                    ['level'=>$newLevel,'suspended'=>$newSuspended,'revision'=>$next],
                    ['id'=>$id,'revision'=>$revision], ['%s','%d','%d'], ['%d','%d']);
                if ($result === false) { throw new RuntimeException('membership_storage_error'); }
                if ($result !== 1) { throw new DomainException('stale_revision'); }
                $logged = $this->db->insert($this->audit, [
                    'member_id'=>$id,'actor_user_id'=>$actor,'old_level'=>$oldLevel,'new_level'=>$newLevel,
                    'old_suspended'=>$oldSuspended,'new_suspended'=>$newSuspended,'revision'=>$next,
                    'changed_at'=>gmdate('Y-m-d H:i:s', $now),
                ], ['%d','%d','%s','%s','%d','%d','%d','%s']);
                if ($logged !== 1) { throw new RuntimeException('membership_audit_error'); }
            }
            $this->command('COMMIT');
            return ['number'=>$number,'level'=>$newLevel,'suspended'=>(bool) $newSuspended,
                'revision'=>$next,'changed'=>$changed];
        } catch (Throwable $e) {
            $this->db->query('ROLLBACK');
            throw $e;
        }
    }
}
