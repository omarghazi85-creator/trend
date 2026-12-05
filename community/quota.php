<?php
/**
 * Bounded, request-only persistent quotas for community actions.
 * Development only: no table creation, hooks, jobs or endpoint registration.
 * The HTTP adapter must supply a server clock, authenticated user ID and
 * trusted client IP (never an unvalidated forwarding header).
 */
declare(strict_types=1);

final class ATN_Community_Quota {
    private const BUCKETS = 4096;
    // [seconds per fixed window, allowed requests]; conservative pilot defaults.
    private const POLICY = [
        'enrollment_request' => [900, 3],
        'enrollment_confirm' => [900, 8],
        'membership_renew' => [300, 5],
        'membership_view' => [60, 20],
        'public_verify' => [60, 60],
    ];
    private $db;
    private string $table;
    private string $secret;

    public function __construct($wpdb, string $secret) {
        $this->db = $wpdb;
        $this->table = $wpdb->prefix . 'atn_community_quota';
        if (!preg_match('/^[A-Za-z0-9_]{1,64}$/D', $this->table) || strlen($secret) < 32) {
            throw new InvalidArgumentException('invalid_quota_configuration');
        }
        $this->secret = $secret;
    }

    // Installation remains a separate, explicitly approved operation.
    public function schemaSql(): string {
        return "CREATE TABLE {$this->table} (
            action varchar(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            bucket smallint unsigned NOT NULL,
            window_start bigint unsigned NOT NULL,
            hits smallint unsigned NOT NULL,
            PRIMARY KEY  (action,bucket)
        ) ENGINE=InnoDB " . $this->db->get_charset_collate() . ";";
    }

    private function write(string $sql, ...$args): int {
        $prepared = $this->db->prepare($sql, ...$args);
        if (!is_string($prepared) || $prepared === '') {
            throw new RuntimeException('quota_storage_error');
        }
        $changed = $this->db->query($prepared);
        if (!is_int($changed) || $changed < 0) {
            throw new RuntimeException('quota_storage_error');
        }
        return $changed;
    }

    private function consume(string $action, string $subject, int $now): bool {
        if (!isset(self::POLICY[$action]) || $now < 1) {
            throw new InvalidArgumentException('invalid_quota_request');
        }
        [$seconds, $limit] = self::POLICY[$action];
        $window = intdiv($now, $seconds) * $seconds;
        $digest = hash_hmac('sha256', "atn-quota-v1\n" . $action . "\n" . $subject, $this->secret, true);
        $bucket = unpack('n', substr($digest, 0, 2))[1] % self::BUCKETS;
        // At most 4096 rows per allowed action, irrespective of distinct clients.
        // Collisions share capacity conservatively; no raw IP/user ID is stored.
        // A no-op upsert initializes a slot without resetting a concurrent count.
        $this->write("INSERT INTO {$this->table} (action,bucket,window_start,hits)
            VALUES (%s,%d,%d,0) ON DUPLICATE KEY UPDATE bucket = bucket",
            $action, $bucket, $window);
        // The WHERE clause excludes exhausted or newer windows, even with
        // CLIENT_FOUND_ROWS. The conditional increment is atomic in InnoDB.
        // Assign hits before window_start (MySQL single-table assignment order).
        $changed = $this->write("UPDATE {$this->table}
            SET hits = IF(window_start < %d, 1, hits + 1), window_start = %d
            WHERE action = %s AND bucket = %d AND
                (window_start < %d OR (window_start = %d AND hits < %d))",
            $window, $window, $action, $bucket, $window, $window, $limit);
        if ($changed > 1) { throw new RuntimeException('quota_storage_error'); }
        return $changed === 1;
    }

    public function forOwner(int $userId, string $action, int $now): bool {
        if ($userId < 1 || $action === 'public_verify') {
            throw new InvalidArgumentException('invalid_quota_owner');
        }
        return $this->consume($action, 'user:' . $userId, $now);
    }

    public function forPublicClient(string $trustedIp, int $now): bool {
        if (strlen($trustedIp) > 45 || !filter_var($trustedIp, FILTER_VALIDATE_IP)) {
            throw new InvalidArgumentException('invalid_quota_client');
        }
        $packed = inet_pton($trustedIp);
        if ($packed === false) { throw new InvalidArgumentException('invalid_quota_client'); }
        // Normalize IPv4-mapped IPv6; group other IPv6 addresses by /64
        // so rotating the interface identifier does not reset the quota.
        if (strlen($packed) === 16 && substr($packed, 0, 12) === str_repeat("\0", 10) . "\xff\xff") {
            $packed = substr($packed, 12);
        } elseif (strlen($packed) === 16) {
            $packed = substr($packed, 0, 8);
        }
        return $this->consume('public_verify', 'ip:' . bin2hex($packed), $now);
    }
}
