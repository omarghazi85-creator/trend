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

    // Match the existing adapter DDL, accepting optional integer display widths
    // reported by MariaDB/MySQL versions. A unique index on a truncated or
    // case-insensitive token is not equivalent to the intended token contract.
    private const TYPES = [
        'members'=>['id'=>'bigint unsigned','user_id'=>'bigint unsigned','country'=>'char(2)',
            'level'=>'varchar(20)','joined_on'=>'date','expires_on'=>'date','suspended'=>'tinyint unsigned',
            'verification_token'=>'char(64)','revision'=>'bigint unsigned'],
        'quota'=>['action'=>'varchar(24)','bucket'=>'smallint unsigned','window_start'=>'bigint unsigned','hits'=>'smallint unsigned'],
        'audit'=>['id'=>'bigint unsigned','member_id'=>'bigint unsigned','actor_user_id'=>'bigint unsigned',
            'old_level'=>'varchar(20)','new_level'=>'varchar(20)','old_suspended'=>'tinyint unsigned',
            'new_suspended'=>'tinyint unsigned','revision'=>'bigint unsigned','changed_at'=>'datetime'],
    ];

    private static function columnTypeMatches(array $metadata, string $expected): bool {
        $type = strtolower((string) ($metadata['column_type'] ?? ''));
        $type = preg_replace('/^(bigint|smallint|tinyint)\\([0-9]+\\) unsigned$/D', '$1 unsigned', $type);
        if ($expected === 'datetime' && $type === 'datetime(0)') { $type = 'datetime'; }
        if ($type !== $expected || !array_key_exists('collation_name', $metadata)) { return false; }
        $text = strpos($expected, 'char(') !== false;
        return $text ? $metadata['collation_name'] === 'ascii_bin' : $metadata['collation_name'] === null;
    }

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

    /** Exactly five scoped catalog queries. Never queries member records or installs tables.
     * This checks structural prerequisites, not migrations, data integrity,
     * permissions, actual transaction behavior or production readiness by itself.
     * The release reviewer must separately confirm visibility of all trigger metadata.
     */
    public function inspect(): array {
        $tables = $this->metadata("SELECT TABLE_NAME AS table_name, ENGINE AS engine, TABLE_TYPE AS table_type
            FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (%s,%s,%s)");
        $columns = $this->metadata("SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name, IS_NULLABLE AS is_nullable, EXTRA AS extra,
            COLUMN_TYPE AS column_type, COLLATION_NAME AS collation_name, COLUMN_DEFAULT AS column_default
            FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (%s,%s,%s)");
        $indexes = $this->metadata("SELECT TABLE_NAME AS table_name, INDEX_NAME AS index_name,
            NON_UNIQUE AS non_unique, SEQ_IN_INDEX AS seq_in_index, COLUMN_NAME AS column_name, SUB_PART AS sub_part
            FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (%s,%s,%s)");
        // The approved schema has no foreign keys. An inherited ON DELETE
        // CASCADE from wp_users (or another parent) could silently delete
        // a permanent membership number or audit history outside our service.
        // Unapproved CHECK constraints can also reject valid country codes,
        // renewals, level transitions or quota updates. Inspect both types in
        // the same scoped catalog query; do not modify existing constraints.
        $constraints = $this->metadata("SELECT TABLE_NAME AS table_name, CONSTRAINT_TYPE AS constraint_type
            FROM information_schema.TABLE_CONSTRAINTS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (%s,%s,%s)
            AND CONSTRAINT_TYPE IN ('FOREIGN KEY','CHECK')");
        // A legacy trigger can silently rewrite the permanent number, renewal
        // expiry, quota or audit history even when columns and indexes match.
        // Inspect only triggers attached to the three community tables. Never
        // retrieve trigger bodies or execute, disable or drop existing triggers.
        $triggers = $this->metadata("SELECT EVENT_OBJECT_TABLE AS table_name
            FROM information_schema.TRIGGERS
            WHERE EVENT_OBJECT_SCHEMA = DATABASE() AND EVENT_OBJECT_TABLE IN (%s,%s,%s)");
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
                if (!self::columnTypeMatches($matches[0], self::TYPES[$key][$column])) {
                    $issues[] = 'invalid_column_type_or_collation:' . $column;
                }
                // Membership numbers and audit IDs rely on database allocation.
                if ($column === 'id' && strtolower((string) ($matches[0]['extra'] ?? '')) !== 'auto_increment') {
                    $issues[] = 'missing_auto_increment:' . $column;
                }
                // Every non-ID contract field is an ordinary writable column.
                // Generated or automatically updated fields can defeat explicit
                // inserts, optimistic revisions and audit timestamps.
                if ($column !== 'id' && ($matches[0]['extra'] ?? null) !== '') {
                    $issues[] = 'unexpected_column_extra:' . $column;
                }
            }
            // The existing INSERT statements enumerate contract columns only.
            // In strict SQL mode an extra NOT NULL field without a default
            // makes those inserts fail, even if every required column is valid.
            // Permit nullable/defaulted fields and explicitly generated fields.
            $extraColumns = array_diff_key($found, array_fill_keys($contract['columns'], true));
            ksort($extraColumns, SORT_STRING);
            foreach ($extraColumns as $column => $rows) {
                $row = $rows[0];
                $generated = in_array($row['extra'] ?? null, ['VIRTUAL GENERATED','STORED GENERATED'], true);
                if (count($rows) !== 1 ||
                    !in_array($row['is_nullable'] ?? null, ['YES','NO'], true) ||
                    !array_key_exists('column_default', $row) ||
                    (!$generated && $row['is_nullable'] === 'NO' && $row['column_default'] === null)) {
                    $issues[] = 'incompatible_extra_column:' . $column;
                }
            }
            // Additional UNIQUE constraints can change ON DUPLICATE KEY
            // behavior (owner allocation or quota initialization) or reject
            // legitimate audit entries. Ordinary nonunique indexes are fine.
            $unexpected = [];
            foreach ($indexes as $row) {
                if (($row['table_name'] ?? null) !== $name) { continue; }
                $indexName = $row['index_name'] ?? null;
                if (is_string($indexName) && !array_key_exists($indexName, $contract['unique']) &&
                    (string) ($row['non_unique'] ?? '') !== '1') {
                    $unexpected[$indexName] = true;
                }
            }
            ksort($unexpected, SORT_STRING);
            foreach (array_keys($unexpected) as $indexName) {
                $issues[] = 'unexpected_unique_index:' . $indexName;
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
            $unexpectedConstraints = [];
            foreach ($constraints as $row) {
                if (($row['table_name'] ?? null) !== $name) { continue; }
                $type = $row['constraint_type'] ?? null;
                if ($type === 'FOREIGN KEY') { $unexpectedConstraints['unexpected_foreign_key'] = true; }
                elseif ($type === 'CHECK') { $unexpectedConstraints['unexpected_check_constraint'] = true; }
                else { $unexpectedConstraints['unknown_constraint_type'] = true; }
            }
            foreach (['unexpected_foreign_key','unexpected_check_constraint','unknown_constraint_type'] as $issue) {
                if (isset($unexpectedConstraints[$issue])) { $issues[] = $issue; }
            }
            foreach ($triggers as $row) {
                if (($row['table_name'] ?? null) === $name) {
                    $issues[] = 'unexpected_trigger';
                    break;
                }
            }
            $results[$key] = $issues;
        }
        return ['ready'=>!array_filter($results), 'issues'=>$results];
    }
}
