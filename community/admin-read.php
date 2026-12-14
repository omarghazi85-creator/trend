<?php
/**
 * Read-only, request-scoped administration queries. Development only.
 * No endpoint, hooks, installation, cron or account capability changes.
 * Use primary-key pagination rather than offsets or unbounded counts.
 */
declare(strict_types=1);
require_once __DIR__ . '/membership.php';

final class ATN_Community_Admin_Read {
    private $db;
    private string $members;
    private string $audit;
    private $actor;
    private $clock;
    public function __construct($wpdb, callable $actor, callable $clock) {
        $this->db = $wpdb;
        $this->members = $wpdb->prefix . 'atn_community_members';
        $this->audit = $wpdb->prefix . 'atn_community_audit';
        foreach ([$this->members, $this->audit] as $table) {
            if (!preg_match('/^[A-Za-z0-9_]{1,64}$/D', $table)) {
                throw new InvalidArgumentException('invalid_table_name');
            }
        }
        $this->actor = $actor;
        $this->clock = $clock;
    }
    public static function wordpress($wpdb, int $now): self {
        return new self($wpdb, static function(): ?int {
            if (!is_user_logged_in() || wp_get_session_token() === '' || !current_user_can('manage_options')) {
                return null;
            }
            return (int) get_current_user_id();
        }, static fn(): int => $now);
    }
    private function authorize(): void {
        $actor = ($this->actor)();
        if (!is_int($actor) || $actor < 1) { throw new DomainException('administrator_required'); }
    }
    private function id(string $number): string {
        if (!preg_match('/^AT-[0-9]{6,18}$/D', $number)) {
            throw new InvalidArgumentException('invalid_membership_identity');
        }
        // Keep exact BIGINT comparisons for IDs above the browser-safe integer limit.
        // Fail closed on platforms where the integer cannot round-trip.
        $id = ltrim(substr($number, 3), '0');
        if ($id === '' || (string) (int) $id !== $id || 'AT-' . str_pad($id, 6, '0', STR_PAD_LEFT) !== $number) {
            throw new InvalidArgumentException('invalid_membership_identity');
        }
        return $id;
    }
    private function pageSize(int $limit): void {
        if ($limit < 1 || $limit > 20) { throw new InvalidArgumentException('invalid_page_size'); }
    }
    private function rows(string $query, ...$args): array {
        $sql = $this->db->prepare($query, ...$args);
        if (!is_string($sql) || $sql === '') { throw new RuntimeException('membership_storage_error'); }
        $rows = $this->db->get_results($sql, 'ARRAY_A');
        if (!is_array($rows) || $this->db->last_error !== '') {
            throw new RuntimeException('membership_storage_error');
        }
        return $rows;
    }
    private function today(): string {
        $now = ($this->clock)();
        if (!is_int($now) || $now < 1) { throw new RuntimeException('invalid_clock'); }
        return (new DateTimeImmutable('@' . $now))->setTimezone(new DateTimeZone('Asia/Riyadh'))->format('Y-m-d');
    }
    // Revisions and audit actor IDs must round-trip exactly in the browser.
    private function positiveSafeInteger($raw): int {
        if ((!is_int($raw) && (!is_string($raw) || !preg_match('/^[1-9][0-9]{0,15}$/D', $raw))) ||
            filter_var($raw, FILTER_VALIDATE_INT, ['options'=>['min_range'=>1,'max_range'=>9007199254740991]]) === false) {
            throw new RuntimeException('membership_storage_error');
        }
        return (int) $raw;
    }
    // The administration view must not turn corrupt database values into
    // apparently valid suspension or promotion decisions.
    private function suspension($raw): bool {
        if (!in_array($raw, [0, 1, '0', '1', false, true], true)) {
            throw new RuntimeException('membership_storage_error');
        }
        return (bool) $raw;
    }
    private function level($raw): string {
        if (!in_array($raw, ATN_Community_Membership::LEVELS, true)) {
            throw new RuntimeException('membership_storage_error');
        }
        return $raw;
    }
    private function country($raw): string {
        if (!is_string($raw) || !ATN_Community_Membership::validCountry($raw)) {
            throw new RuntimeException('membership_storage_error');
        }
        return $raw;
    }
    // Database values must be canonical before being exposed to an administrator.
    // Do not coerce a damaged primary key into another member's permanent number.
    private function storedId($raw): string {
        $id = is_int($raw) || is_string($raw) ? (string) $raw : '';
        if (!preg_match('/^[1-9][0-9]{0,17}$/D', $id)) {
            throw new RuntimeException('membership_storage_error');
        }
        return $id;
    }
    private function storedDay($raw): string {
        if (!is_string($raw) ||
            preg_match('/^([0-9]{4})-([0-9]{2})-([0-9]{2})$/D', $raw, $parts) !== 1 ||
            (int) $parts[1] < 1000 || !checkdate((int) $parts[2], (int) $parts[3], (int) $parts[1])) {
            throw new RuntimeException('membership_storage_error');
        }
        return $raw;
    }
    private function auditTime($raw): string {
        if (!is_string($raw) || preg_match('/^([0-9]{4}-[0-9]{2}-[0-9]{2}) ([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$/D', $raw, $parts) !== 1) {
            throw new RuntimeException('membership_storage_error');
        }
        $this->storedDay($parts[1]);
        return $raw;
    }
    private function member(array $r, string $today): array {
        $number = 'AT-' . str_pad($this->storedId($r['id'] ?? null), 6, '0', STR_PAD_LEFT);
        $joined = $this->storedDay($r['joined_on'] ?? null);
        $expires = $this->storedDay($r['expires_on'] ?? null);
        if (strcmp($expires, $joined) <= 0 || strcmp($joined, $today) > 0) {
            throw new RuntimeException('membership_storage_error');
        }
        $suspended = $this->suspension($r['suspended'] ?? null);
        try { ATN_Community_Membership::assertStoredRevisionState($r); }
        catch (RuntimeException $e) { throw new RuntimeException('membership_storage_error'); }
        return ['number'=>$number,'country'=>$this->country($r['country'] ?? null),'level'=>$this->level($r['level'] ?? null),
            'joined_on'=>$joined,'expires_on'=>$expires,
            'suspended'=>$suspended,'revision'=>$this->positiveSafeInteger($r['revision'] ?? null),
            'status'=>ATN_Community_Membership::status(['joined_on'=>$joined,'expires_on'=>$expires,'suspended'=>$suspended], $today)];
    }
    public function find(string $number): ?array {
        $this->authorize();
        $id = $this->id($number);
        $today = $this->today();
        $rows = $this->rows("SELECT id,country,level,joined_on,expires_on,suspended,revision
            FROM {$this->members} WHERE id = %d LIMIT 1", $id);
        if ($rows === []) { return null; }
        if (count($rows) !== 1 || $this->storedId($rows[0]['id'] ?? null) !== $id) {
            throw new RuntimeException('membership_storage_error');
        }
        return $this->member($rows[0], $today);
    }
    // A cursor is the last displayed permanent number; one extra row signals
    // more results. No user IDs, emails, verification tokens, or total counts.
    public function members(?string $after = null, int $limit = 20): array {
        $this->authorize();
        $this->pageSize($limit);
        $id = $after === null ? '0' : $this->id($after);
        $today = $this->today();
        $rows = $this->rows("SELECT id,country,level,joined_on,expires_on,suspended,revision
            FROM {$this->members} WHERE id > %d ORDER BY id ASC LIMIT %d", $id, $limit + 1);
        $more = count($rows) > $limit;
        if (count($rows) > $limit + 1) { throw new RuntimeException('membership_storage_error'); }
        $items = [];
        $last = $id;
        // Validate the lookahead row as well: a corrupt row must not promise a next page.
        foreach ($rows as $row) {
            $current = $this->storedId($row['id'] ?? null);
            // Compare canonical decimal strings exactly, never via floating point.
            if (strlen($current) < strlen($last) ||
                (strlen($current) === strlen($last) && strcmp($current, $last) <= 0)) {
                throw new RuntimeException('membership_storage_error');
            }
            $items[] = $this->member($row, $today);
            $last = $current;
        }
        $items = array_slice($items, 0, $limit);
        return ['items'=>$items,'next'=>$more ? $items[count($items)-1]['number'] : null];
    }
    // Uses the existing unique (member_id,revision) audit index. Gaps in
    // revision numbers (e.g. renewals) are expected, not fabricated events.
    public function history(string $number, int $afterRevision = 0, int $limit = 20): array {
        $this->authorize();
        $id = $this->id($number);
        $this->pageSize($limit);
        if ($afterRevision < 0 || $afterRevision > 9007199254740991) { throw new InvalidArgumentException('invalid_revision'); }
        $rows = $this->rows("SELECT actor_user_id,old_level,new_level,old_suspended,new_suspended,revision,changed_at
            FROM {$this->audit} WHERE member_id = %d AND revision > %d ORDER BY revision ASC LIMIT %d",
            $id, $afterRevision, $limit + 1);
        $more = count($rows) > $limit;
        if (count($rows) > $limit + 1) { throw new RuntimeException('membership_storage_error'); }
        $items = [];
        $last = max(1, $afterRevision);
        foreach ($rows as $r) {
            $entry = ['actor_user_id'=>$this->positiveSafeInteger($r['actor_user_id'] ?? null),'old_level'=>$this->level($r['old_level'] ?? null),
                'new_level'=>$this->level($r['new_level'] ?? null),'old_suspended'=>$this->suspension($r['old_suspended'] ?? null),
                'new_suspended'=>$this->suspension($r['new_suspended'] ?? null),'revision'=>$this->positiveSafeInteger($r['revision'] ?? null),
                'changed_at_utc'=>$this->auditTime($r['changed_at'] ?? null)];
            // Enrollment starts at revision 1. The writer only audits real
            // changes; renewal gaps are allowed. Reject invalid cursor data
            // before returning a partial or misleading administration history.
            if ($entry['revision'] <= $last ||
                ($entry['old_level'] === $entry['new_level'] &&
                 $entry['old_suspended'] === $entry['new_suspended'])) {
                throw new RuntimeException('membership_storage_error');
            }
            $items[] = $entry;
            $last = $entry['revision'];
        }
        $items = array_slice($items, 0, $limit);
        return ['items'=>$items,'next'=>$more ? $items[count($items)-1]['revision'] : null];
    }
}
