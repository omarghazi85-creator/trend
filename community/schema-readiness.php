<?php
/**
 * Explicit pre-release schema check for the existing community adapters.
 * No activation, DDL, hooks, member data reads or scheduled work. Invoke only
 * from an authorized release process, never from a visitor request.
 */
declare(strict_types=1);

final class ATN_Community_Schema_Readiness {
    private $db;
    private array $tables;
    private const CONTRACT = [
        'members' => [
            'columns'=>['id','user_id','country','level','joined_on','expires_on','suspended','verification_token','revision'],
            'unique'=>['PRIMARY'=>['id'],'owner_user'=>['user_id'],'verification_token'=>['verification_token']],
        ],
        'quota' => [
            'columns'=>['action','bucket','window_start','hits'],
            'unique'=>['PRIMARY'=>['action','bucket']],
        ],
        'audit' => [
            'columns'=>['id','member_id','actor_user_id','old_level','new_level','old_suspended','new_suspended','revision','changed_at'],
            'unique'=>['PRIMARY'=>['id'],'member_revision'=>['member_id','revision']],
        ],
    ];

    public function __construct($wpdb) {
        $this->db = $wpdb;
        foreach (self::CONTRACT as $key => $contract) {
            $name = $wpdb->prefix . 'atn_community_' . $key;
            if (!preg_match('/^[A-Za-z0-9_]{1,64}$/D', $name)) {
                throw new InvalidArgumentException('invalid_table_name');
            }
            $this->tables[$key] = $name;
        }
    }

    private function metadata(string $sql): array {
        $prepared = $this->db->prepare($sql, ...array_values($this->tables));
        if (!is_string($prepared) || $prepared === '') {
            throw new RuntimeException('community_schema_check_failed');
        }
        $rows = $this->db->get_results($prepared, 'ARRAY_A');
        if (!is_array($rows) || $this->db->last_error !== '') {
            throw new RuntimeException('community_schema_check_failed');
        }
        return $rows;
    }

    /** Exactly three catalog queries. Never queries member records or installs tables.
     * This checks structural prerequisites, not migrations, data integrity,
     * permissions, actual transaction behavior or production readiness by itself.
     */
    public function inspect(): array {
        $tables = $this->metadata("SELECT TABLE_NAME AS table_name, ENGINE AS engine, TABLE_TYPE AS table_type
            FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (%s,%s,%s)");
        $columns = $this->metadata("SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name, IS_NULLABLE AS is_nullable, EXTRA AS extra
            FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (%s,%s,%s)");
        $indexes = $this->metadata("SELECT TABLE_NAME AS table_name, INDEX_NAME AS index_name,
            NON_UNIQUE AS non_unique, SEQ_IN_INDEX AS seq_in_index, COLUMN_NAME AS column_name, SUB_PART AS sub_part
            FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (%s,%s,%s)");
        $results = [];
        foreach (self::CONTRACT as $key => $contract) {
            $name = $this->tables[$key];
            $matches = array_values(array_filter($tables, static fn(array $row): bool => ($row['table_name'] ?? null) === $name));
            $issues = [];
            if (count($matches) !== 1 || ($matches[0]['table_type'] ?? null) !== 'BASE TABLE') {
                $issues[] = 'missing_base_table';
            } elseif (strtolower((string) ($matches[0]['engine'] ?? '')) !== 'innodb') {
                $issues[] = 'non_transactional_engine';
            }
            $found = [];
            foreach ($columns as $row) {
                if (($row['table_name'] ?? null) === $name && is_string($row['column_name'] ?? null)) {
                    $found[$row['column_name']][] = $row;
                }
            }
            foreach ($contract['columns'] as $column) {
                $matches = $found[$column] ?? [];
                if (count($matches) !== 1) {
                    $issues[] = 'missing_or_ambiguous_column:' . $column;
                    continue;
                }
                // All current adapter schemas require NOT NULL, including unique
                // keys (SQL permits multiple NULLs in a UNIQUE index).
                if (($matches[0]['is_nullable'] ?? null) !== 'NO') {
                    $issues[] = 'nullable_or_unknown_column:' . $column;
                }
                // Membership numbers and audit IDs rely on database allocation.
                if ($column === 'id' && strtolower((string) ($matches[0]['extra'] ?? '')) !== 'auto_increment') {
                    $issues[] = 'missing_auto_increment:' . $column;
                }
            }
            foreach ($contract['unique'] as $index => $expected) {
                $parts = [];
                $valid = true;
                foreach ($indexes as $row) {
                    if (($row['table_name'] ?? null) !== $name || ($row['index_name'] ?? null) !== $index) { continue; }
                    $seq = filter_var($row['seq_in_index'] ?? null, FILTER_VALIDATE_INT,
                        ['options'=>['min_range'=>1,'max_range'=>count($expected)]]);
                    if ($seq === false || isset($parts[$seq]) || (string) ($row['non_unique'] ?? '') !== '0' ||
                        !array_key_exists('sub_part', $row) || $row['sub_part'] !== null ||
                        !is_string($row['column_name'] ?? null)) {
                        $valid = false;
                        continue;
                    }
                    $parts[$seq] = $row['column_name'];
                }
                ksort($parts, SORT_NUMERIC);
                if (!$valid || array_keys($parts) !== range(1, count($expected)) || array_values($parts) !== $expected) {
                    $issues[] = 'invalid_unique_index:' . $index;
                }
            }
            $results[$key] = $issues;
        }
        return ['ready'=>!array_filter($results), 'issues'=>$results];
    }
}
