<?php
/** Opt-in development adapter for a server-owned offline preflight plan.
 * No upload endpoint, automatic registration, scheduled work or production
 * inclusion. Configure a private file outside all web-served directories.
 */
declare(strict_types=1);
require_once __DIR__ . '/coverage-screen.php';

final class ATN_Reviewed_Coverage_Resolver {
    private const LIMIT = 262144;
    private const PLAN_LIMIT = 3000000;
    private const KEY = '_atn_reviewed_coverage_v1';
    private string $file;
    private $db;

    public function __construct($wpdb, string $file) {
        if (!is_string($wpdb->postmeta) || !preg_match('/^[A-Za-z0-9_]{1,64}$/D',$wpdb->postmeta)
            || $file === '' || $file[0] !== '/' || !defined('ABSPATH')) {
            throw new InvalidArgumentException('invalid_configuration');
        }
        $this->db = $wpdb;
        $this->file = $file;
    }

    private function plan(): array {
        clearstatcache(true,$this->file);
        $path = realpath($this->file);
        if ($path === false || $path !== $this->file || !is_file($path) || !is_readable($path)) {
            throw new RuntimeException('invalid_plan');
        }
        foreach ([ABSPATH,$_SERVER['DOCUMENT_ROOT'] ?? ''] as $root) {
            if ($root === '') { continue; }
            $root = realpath($root);
            if ($root === false || $path === $root || str_starts_with($path,rtrim($root,'/').'/')) {
                throw new RuntimeException('invalid_plan');
            }
        }
        // Only a trusted operator may replace this private file atomically.
        // No path or candidate is taken from the request.
        // A second hard link can expose the same private bytes under a web
        // root. Check the path inode and the opened descriptor, not just its
        // name and permission bits. The operator and ancestors remain trusted.
        $before = @lstat($path);
        if (!$before || ($before['mode'] & 0170000) !== 0100000 || $before['nlink'] !== 1) {
            throw new RuntimeException('invalid_plan');
        }
        $handle = @fopen($path,'rb');
        if ($handle === false) { throw new RuntimeException('invalid_plan'); }
        try {
            $stat = fstat($handle);
            if (!$stat || ($stat['mode'] & 0170000) !== 0100000 ||
                ($stat['mode'] & 0077) !== 0 || $stat['nlink'] !== 1 ||
                $stat['dev'] !== $before['dev'] || $stat['ino'] !== $before['ino'] ||
                $stat['size'] > self::PLAN_LIMIT) {
                throw new RuntimeException('invalid_plan');
            }
            $raw = stream_get_contents($handle,self::PLAN_LIMIT+1);
            if ($raw === false || strlen($raw) > self::PLAN_LIMIT || strlen($raw) !== $stat['size']) {
                throw new RuntimeException('invalid_plan');
            }
        } finally { fclose($handle); }
        // Preserve JSON container types: an object with numeric keys is not
        // a list, even when associative decoding would turn it into one.
        $decoded = json_decode($raw,false,16,JSON_THROW_ON_ERROR);
        if (!($decoded instanceof stdClass) || !ATN_Reviewed_Coverage_Write::uniqueJsonKeys($raw)) {
            throw new RuntimeException('invalid_plan');
        }
        $plan = (array)$decoded;
        if (count($plan) !== 3 || ($plan['version'] ?? null) !== 1 ||
            ($plan['scope'] ?? null) !== 'offline_wordpress_coverage_preflight_only' ||
            !is_array($plan['updates'] ?? null) || !array_is_list($plan['updates']) ||
            count($plan['updates']) > 5) {
            throw new RuntimeException('invalid_plan');
        }
        $pages = [];
        foreach ($plan['updates'] as $update) {
            if (!($update instanceof stdClass)) { throw new RuntimeException('invalid_plan'); }
            $update = (array)$update;
            if (count($update) !== 4 ||
                ($update['metaKey'] ?? null) !== self::KEY ||
                !is_string($update['pageUrl'] ?? null) ||
                strlen($update['pageUrl']) > 240 ||
                !preg_match('~^https://arabiatrend\.com/trend-archive/(sa|ae|eg|kw|qa|bh|om|jo|lb|iq|sy|sd|ps|ye|ly|tn|dz|ma|mr|so|dj|km)-(?:search|music|week)-[a-z0-9]+(?:-[a-z0-9]+)*/$~D',$update['pageUrl']) ||
                isset($pages[$update['pageUrl']]) ||
                !array_key_exists('expectedMetaValue',$update) ||
                ($update['expectedMetaValue'] !== null && (!is_string($update['expectedMetaValue']) ||
                strlen($update['expectedMetaValue']) > self::LIMIT)) ||
                !is_string($update['metaValue'] ?? null) || strlen($update['metaValue']) > self::LIMIT) {
                throw new RuntimeException('invalid_plan');
            }
            $pages[$update['pageUrl']] = $update;
        }

        // Recheck the whole private plan, not only the requested page. The
        // offline planner's five-article budget counts distinct newly linked
        // articles across all pages, not existing links or slash aliases.
        $newArticles = [];
        foreach ($pages as $update) {
            $preview = ATN_Reviewed_Coverage_Write::reviewPreview(
                $update['pageUrl'],$update['expectedMetaValue'],$update['metaValue']);
            foreach ($preview['candidate'] as $key => $block) {
                $priorCount = count($preview['prior'][$key]['articles'] ?? []);
                foreach (array_slice($block['articles'],$priorCount) as $article) {
                    $identity = rtrim($article['url'],'/');
                    if (isset($newArticles[$identity]) && $newArticles[$identity] !== $article['title']) {
                        throw new RuntimeException('invalid_plan');
                    }
                    $newArticles[$identity] = $article['title'];
                    if (count($newArticles) > 5) { throw new RuntimeException('invalid_plan'); }
                }
            }
        }
        return $pages;
    }

    public function __invoke(int $id): ?array {
        if ($id < 1 || !is_user_logged_in() || wp_get_session_token() === '' ||
            !current_user_can('edit_others_posts') || !current_user_can('edit_post',$id)) {
            throw new DomainException('editor_required');
        }
        $post = get_post($id);
        if (!atn_lightview_archive_focus_post($post) || $post->post_password !== '') {
            throw new DomainException('invalid_archive');
        }
        $page = get_permalink($post);
        if (!is_string($page)) { throw new DomainException('invalid_archive'); }
        $update = $this->plan()[$page] ?? null;
        if ($update === null) { return null; }
        $preview = ATN_Reviewed_Coverage_Write::reviewPreview($page,$update['expectedMetaValue'],$update['metaValue']);
        // Read only the selected private key, detect duplicates, and never
        // transfer oversized metadata. A collation-equivalent but byte-different
        // key must remain visible as a NULL sentinel, not as a valid baseline.
        // The writer repeats CAS under lock.
        $sql = $this->db->prepare("SELECT CASE WHEN OCTET_LENGTH(meta_value) <= %d AND BINARY meta_key = BINARY %s THEN meta_value ELSE NULL END AS meta_value
            FROM {$this->db->postmeta} WHERE post_id = %d AND meta_key = %s LIMIT 2",
            self::LIMIT,self::KEY,$id,self::KEY);
        if (!is_string($sql) || $sql === '') { throw new RuntimeException('storage_error'); }
        $rows = $this->db->get_results($sql,'ARRAY_A');
        if (!is_array($rows) || $this->db->last_error !== '') { throw new RuntimeException('storage_error'); }
        if (count($rows) > 1 || (count($rows) === 1 && !is_string($rows[0]['meta_value'] ?? null))) {
            throw new DomainException('stale_metadata');
        }
        $current = $rows ? $rows[0]['meta_value'] : null;
        // Already applied: no replay. Otherwise require byte-exact baseline.
        if ($current === $update['metaValue']) { return null; }
        if ($current !== $update['expectedMetaValue']) { throw new DomainException('stale_metadata'); }
        if ($preview['count'] === 0) { return null; }
        return ['page'=>$page,'expected'=>$current,'next'=>$update['metaValue']];
    }
}

/** Explicitly construct in isolated WordPress; registration remains opt-in. */
function atn_reviewed_coverage_development_screen($wpdb,string $privatePlan): ATN_Reviewed_Coverage_Screen {
    return new ATN_Reviewed_Coverage_Screen(new ATN_Reviewed_Coverage_Write($wpdb),
        new ATN_Reviewed_Coverage_Resolver($wpdb,$privatePlan));
}
