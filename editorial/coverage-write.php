<?php
/**
 * Explicit development-only writer for one reviewed archive page.
 * Not included by the live plugin; no routes, hooks or automatic imports.
 * Requires InnoDB posts/postmeta on a dedicated request connection, and this
 * adapter must be the sole writer of the private key. Verify those conditions
 * and real database concurrency before any release. Never nest a transaction.
 */
declare(strict_types=1);

final class ATN_Reviewed_Coverage_Write {
    private const KEY = '_atn_reviewed_coverage_v1';
    private const LIMIT = 262144;
    private $db;
    public function __construct($wpdb) {
        $this->db = $wpdb;
        foreach ([$wpdb->posts, $wpdb->postmeta] as $table) {
            if (!is_string($table) || !preg_match('/^[A-Za-z0-9_]{1,64}$/D', $table)) {
                throw new InvalidArgumentException('invalid_table');
            }
        }
    }

    private static function keys(array $value, array $keys): bool {
        return count($value) === count($keys) && !array_diff($keys, array_keys($value));
    }
    private static function title($value): bool {
        // Match the offline reviewed-label guard; reject malformed UTF-8 as well.
        if (!is_string($value) || strlen($value) > 960 ||
            preg_match('/[<>\p{Cc}\x{202a}-\x{202e}]/u', $value) !== 0) { return false; }
        // The offline planner caps JavaScript string.length at 240 UTF-16
        // units. Count supplementary scalars twice; no mbstring dependency.
        $points = preg_match_all('/./us', $value);
        $astral = preg_match_all('/[\x{10000}-\x{10ffff}]/u', $value);
        return $points !== false && $astral !== false && $points + $astral <= 240
            && atn_lightview_archive_title_allowed($value);
    }
    /** Match the offline planner's country, archive kind and slug grammar. */
    private static function pageCountry(string $page): ?string {
        if (strlen($page) > 240 || !preg_match('~^https://arabiatrend\.com/trend-archive/(sa|ae|eg|kw|qa|bh|om|jo|lb|iq|sy|sd|ps|ye|ly|tn|dz|ma|mr|so|dj|km)-(?:search|music|week)-[a-z0-9]+(?:-[a-z0-9]+)*/$~D',$page,$m)) {
            return null;
        }
        return $m[1];
    }
    /** JSON is already syntax-checked and bounded by the caller and depth 16.
     * Reject repeated decoded keys just like the offline planner. Each
     * object has its own key set; quoted values cannot introduce tokens. */
    public static function uniqueJsonKeys(string $raw): bool {
        $stack = [];
        $length = strlen($raw);
        for ($i = 0; $i < $length; $i++) {
            $c = $raw[$i];
            if ($c === '{') { $stack[] = []; }
            elseif ($c === '[') { $stack[] = null; }
            elseif ($c === '}' || $c === ']') { array_pop($stack); }
            elseif ($c === '"') {
                $start = $i++;
                for (; $i < $length; $i++) {
                    if ($raw[$i] === '\\') { $i++; }
                    elseif ($raw[$i] === '"') { break; }
                }
                $last = count($stack) - 1;
                if (!isset($stack[$last])) { continue; }
                $next = $i + 1;
                while ($next < $length && strpos(" \t\r\n", $raw[$next]) !== false) { $next++; }
                if ($next >= $length || $raw[$next] !== ':') { continue; }
                $key = json_decode(substr($raw, $start, $i - $start + 1));
                if (!is_string($key)) { return false; }
                $key = ':' . $key;
                if (isset($stack[$last][$key])) { return false; }
                $stack[$last][$key] = true;
            }
        }
        return true;
    }
    private static function blocks(string $raw, string $page, string $country): array {
        if (strlen($raw) > self::LIMIT) { throw new InvalidArgumentException('invalid_snapshot'); }
        // Preserve the JSON array/object distinction: associative decoding
        // treats {"0": ...} as a list and {} as an empty array. The offline
        // planner rejects these malformed snapshots; the writer must too.
        $decoded = json_decode($raw, false, 16);
        if (!($decoded instanceof stdClass) || !self::uniqueJsonKeys($raw)) { throw new InvalidArgumentException('invalid_snapshot'); }
        $data = (array)$decoded;
        if (!self::keys($data, ['version','scope','blocks']) ||
            $data['version'] !== 1 || $data['scope'] !== 'offline_reviewed_coverage_only' ||
            !is_array($data['blocks']) || count($data['blocks']) > 80 ||
            array_values($data['blocks']) !== $data['blocks']) {
            throw new InvalidArgumentException('invalid_snapshot');
        }
        $out = [];
        foreach ($data['blocks'] as $block) {
            if (!($block instanceof stdClass)) { throw new InvalidArgumentException('invalid_snapshot'); }
            $block = (array)$block;
            if (!self::keys($block, ['detailUrl','detailTitle','country','articles']) ||
                !is_string($block['detailUrl']) || strlen($block['detailUrl']) > 240 || !self::title($block['detailTitle']) ||
                $block['country'] !== $country || !is_array($block['articles']) ||
                count($block['articles']) < 1 || count($block['articles']) > 5 ||
                array_values($block['articles']) !== $block['articles'] ||
                !preg_match('~^' . preg_quote(rtrim($page,'/'),'~') . '/?\?atn_item=([a-f0-9]{16})$~D',
                    $block['detailUrl'], $match) || isset($out[$match[1]])) {
                throw new InvalidArgumentException('invalid_snapshot');
            }
            $seen = [];
            foreach ($block['articles'] as $index => $article) {
                if (!($article instanceof stdClass)) { throw new InvalidArgumentException('invalid_snapshot'); }
                $article = (array)$article;
                if (!self::keys($article, ['url','title']) ||
                    !is_string($article['url']) || !self::title($article['title']) ||
                    !preg_match('~^https://arabiatrend\.com/archives/([1-9][0-9]{0,11})/?$~D',$article['url'],$m) ||
                    isset($seen[$m[1]])) {
                    throw new InvalidArgumentException('invalid_snapshot');
                }
                $seen[$m[1]] = true;
                // Keep the original property order for strict additive checks.
                $block['articles'][$index] = $article;
            }
            $out[$match[1]] = $block;
        }
        return $out;
    }
    /** Only append; preserve all prior URLs, titles and order exactly. */
    private static function additions(array $old, array $new): array {
        if (array_slice(array_keys($new), 0, count($old)) !== array_keys($old)) {
            throw new DomainException('non_additive_snapshot');
        }
        $added = [];
        foreach ($new as $key => $block) {
            $prior = $old[$key] ?? null;
            $count = 0;
            if ($prior !== null) {
                $count = count($prior['articles']);
                if ($prior['detailUrl'] !== $block['detailUrl'] ||
                    $prior['detailTitle'] !== $block['detailTitle'] ||
                    $prior['country'] !== $block['country'] ||
                    array_slice($block['articles'], 0, $count) !== $prior['articles']) {
                    throw new DomainException('non_additive_snapshot');
                }
            }
            foreach (array_slice($block['articles'], $count) as $article) {
                $added[] = [$key, $block['detailTitle'], $article];
                if (count($added) > 5) { throw new DomainException('addition_limit'); }
            }
        }
        return $added;
    }
    /** Read-only validation for the editor's preview; reuse the writer's exact
     * schema, same-country checks and additive limits. No database operations. */
    public static function reviewPreview(string $page, ?string $expected, string $next): array {
        $country = self::pageCountry($page);
        if ($country === null) {
            throw new InvalidArgumentException('invalid_snapshot');
        }
        $old = $expected === null ? [] : self::blocks($expected,$page,$country);
        $new = self::blocks($next,$page,$country);
        $added = self::additions($old,$new);
        return ['prior'=>$old,'candidate'=>$new,'count'=>count($added)];
    }
    private function query(string $sql, ...$args): int {
        $prepared = $args ? $this->db->prepare($sql,...$args) : $sql;
        if (!is_string($prepared) || $prepared === '') { throw new RuntimeException('storage_error'); }
        $result = $this->db->query($prepared);
        if (!is_int($result) || $result < 0) { throw new RuntimeException('storage_error'); }
        return $result;
    }
    private function rows(string $sql, ...$args): array {
        $prepared = $this->db->prepare($sql,...$args);
        if (!is_string($prepared) || $prepared === '') { throw new RuntimeException('storage_error'); }
        $rows = $this->db->get_results($prepared, 'ARRAY_A');
        if (!is_array($rows) || $this->db->last_error !== '') { throw new RuntimeException('storage_error'); }
        return $rows;
    }
    private static function collectReviewedPosts($post,array $added): array {
        if (!$added) { return []; }
        $cards = atn_lightview_archive_focus_cards($post->post_content);
        $reviewedPosts = [];
        foreach ($added as [$key,$name,$article]) {
            if (($cards[$key]['name'] ?? null) !== $name) { throw new DomainException('stale_archive_item'); }
            preg_match('~/archives/([0-9]+)~',$article['url'],$a);
            $p = get_post((int)$a[1]);
            if (!($p instanceof WP_Post) || $p->post_type !== 'post' || $p->post_status !== 'publish' ||
                $p->post_password !== '' || $p->post_title !== $article['title'] ||
                rtrim((string)get_permalink($p),'/') !== rtrim($article['url'],'/')) {
                throw new DomainException('stale_article');
            }
            $reviewedPosts[(int)$a[1]] = [$p->post_title, $p->post_name, hash('sha256', $p->post_content)];
        }
        // A bounded, deterministic order avoids duplicate locks for a shared article.
        ksort($reviewedPosts, SORT_NUMERIC);
        return $reviewedPosts;
    }
    private static function fingerprint($post,array $reviewedPosts): string {
        return hash('sha256',json_encode([$post->post_name,hash('sha256',$post->post_content),$reviewedPosts],JSON_THROW_ON_ERROR));
    }
    /** Bind the human review to the content seen at preview time. */
    public static function reviewFingerprint(int $id,string $page,?string $expected,string $next): string {
        if (!is_user_logged_in() || wp_get_session_token() === '' ||
            !current_user_can('edit_others_posts') || !current_user_can('edit_post',$id)) {
            throw new DomainException('editor_required');
        }
        $post = get_post($id);
        if (!atn_lightview_archive_focus_post($post) || $post->post_password !== '' ||
            get_permalink($post) !== $page) { throw new DomainException('invalid_archive'); }
        $preview = self::reviewPreview($page,$expected,$next);
        return self::fingerprint($post,self::collectReviewedPosts($post,self::additions($preview['prior'],$preview['candidate'])));
    }
    /** The nonce binds the preview bytes and its content fingerprint.
     * No generic endpoint is provided. A null baseline means absent, not empty.
     * The writer rejects a missing fingerprint even with a valid legacy nonce.
     */
    public static function nonceAction(int $id, ?string $expected, string $next, ?string $reviewFingerprint = null): string {
        return 'atn_reviewed_coverage_' . $id . '_' . hash('sha256', json_encode([$expected,$next,$reviewFingerprint], JSON_THROW_ON_ERROR));
    }
    public function save(string $method, int $id, string $page, ?string $expected, string $next, string $nonce, ?string $reviewFingerprint = null): string {
        if ($method !== 'POST' || $id < 1 || !is_user_logged_in() || wp_get_session_token() === '' ||
            !current_user_can('edit_others_posts') || !current_user_can('edit_post',$id)) {
            throw new DomainException('editor_required');
        }
        if (strlen($next) > self::LIMIT || ($expected !== null && strlen($expected) > self::LIMIT) ||
            $nonce === '' || strlen($nonce) > 256 ||
            ($reviewFingerprint === null || !preg_match('/^[a-f0-9]{64}$/D',$reviewFingerprint)) ||
            wp_verify_nonce($nonce, self::nonceAction($id,$expected,$next,$reviewFingerprint)) === false) {
            throw new DomainException('invalid_review');
        }
        $post = get_post($id);
        if (!atn_lightview_archive_focus_post($post) || $post->post_password !== '' ||
            get_permalink($post) !== $page || strlen($page) > 240 ||
            ($country = self::pageCountry($page)) === null ||
            substr($post->post_name,0,2) !== $country) {
            throw new DomainException('invalid_archive');
        }
        $old = $expected === null ? [] : self::blocks($expected,$page,$country);
        $new = self::blocks($next,$page,$country);
        $added = self::additions($old,$new);
        $reviewedPosts = self::collectReviewedPosts($post,$added);
        if (!hash_equals($reviewFingerprint,self::fingerprint($post,$reviewedPosts))) {
            throw new DomainException('stale_article');
        }
        if (!$added) { return 'unchanged'; }
        // Lock the archive row to serialize this adapter's first inserts. Then
        // compare the current metadata under lock, not a cached WordPress read.
        $this->query('START TRANSACTION');
        try {
            $locked = $this->rows("SELECT ID FROM {$this->db->posts} WHERE ID = %d AND post_type = 'page'
                AND post_status = 'publish' AND post_password = '' AND post_parent = 61269
                AND BINARY post_name = BINARY %s AND BINARY post_content = BINARY %s FOR UPDATE",
                $id,$post->post_name,$post->post_content);
            if (count($locked) !== 1) { throw new DomainException('stale_archive_item'); }
            // The initial WP_Post read may be stale or a concurrent editor may
            // change the article before the transaction. Check the actual row
            // and keep its lock until commit; only the <=5 new links are checked.
            foreach ($reviewedPosts as $articleId => [$title,$slug,$bodyHash]) {
                $articleRows = $this->rows("SELECT ID FROM {$this->db->posts} WHERE ID = %d AND post_type = 'post'
                    AND post_status = 'publish' AND post_password = ''
                    AND BINARY post_title = BINARY %s AND BINARY post_name = BINARY %s
                    AND SHA2(post_content, 256) = %s FOR UPDATE",
                    $articleId,$title,$slug,$bodyHash);
                if (count($articleRows) !== 1) { throw new DomainException('stale_article'); }
            }
            // Bound the locked read just as the preview resolver does. A
            // stale or externally corrupted LONGTEXT row must not be copied
            // into PHP memory. Keep the row visible (NULL sentinel) so an
            // oversized value or collation-equivalent noncanonical key cannot
            // be mistaken for absent or valid metadata.
            $rows = $this->rows("SELECT meta_id, CASE WHEN OCTET_LENGTH(meta_value) <= %d AND BINARY meta_key = BINARY %s THEN meta_value ELSE NULL END AS meta_value
                FROM {$this->db->postmeta} WHERE post_id = %d AND meta_key = %s LIMIT 2 FOR UPDATE",
                self::LIMIT,self::KEY,$id,self::KEY);
            if (count($rows) > 1 || ($expected === null ? $rows !== [] :
                (count($rows) !== 1 || $rows[0]['meta_value'] !== $expected))) {
                throw new DomainException('stale_metadata');
            }
            if ($expected === null) {
                $changed = $this->query("INSERT INTO {$this->db->postmeta} (post_id,meta_key,meta_value)
                    VALUES (%d,%s,%s)",$id,self::KEY,$next);
            } else {
                $changed = $this->query("UPDATE {$this->db->postmeta} SET meta_value = %s
                    WHERE meta_id = %d AND post_id = %d AND meta_key = %s AND BINARY meta_value = BINARY %s",
                    $next,(int)$rows[0]['meta_id'],$id,self::KEY,$expected);
            }
            if ($changed !== 1) { throw new DomainException('stale_metadata'); }
            $this->query('COMMIT');
        } catch (Throwable $e) {
            $this->db->query('ROLLBACK');
            throw $e;
        }
        wp_cache_delete($id,'post_meta');
        return 'saved';
    }
}
