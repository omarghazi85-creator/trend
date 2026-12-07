<?php
/**
 * Explicit development-only editorial review form. No hooks, routes, or
 * production bootstrap. Call render only from a protected editor screen
 * with a server-selected archive and reviewed candidate snapshot.
 */
declare(strict_types=1);
require_once __DIR__ . '/coverage-write.php';

final class ATN_Reviewed_Coverage_Form {
    private const MAX_BYTES = 262144;
    private const MAX_ENCODED = 349528;
    private const FIELDS = ['atn_coverage','archive','page','baseline','candidate','review','nonce','confirm'];

    private static function editor(int $id): void {
        if ($id < 1 || !is_user_logged_in() || wp_get_session_token() === '' ||
            !current_user_can('edit_others_posts') || !current_user_can('edit_post',$id)) {
            throw new DomainException('editor_required');
        }
    }
    private static function validate(int $id, string $page, ?string $expected, string $next): void {
        self::editor($id);
        if (strlen($page) > 240 ||
            !preg_match('~^https://arabiatrend\.com/trend-archive/[a-z]{2}-[a-z0-9-]+/$~D',$page) ||
            ($expected !== null && strlen($expected) > self::MAX_BYTES) ||
            strlen($next) > self::MAX_BYTES || $next === '') {
            throw new InvalidArgumentException('invalid_payload');
        }
        $post = get_post($id);
        if (!atn_lightview_archive_focus_post($post) || $post->post_password !== '' ||
            get_permalink($post) !== $page) {
            throw new DomainException('invalid_archive');
        }
    }
    private static function escape(string $s): string {
        return htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    }
    private static function decode(string $s): string {
        if ($s === '' || strlen($s) > self::MAX_ENCODED) {
            throw new InvalidArgumentException('invalid_payload');
        }
        $raw = base64_decode($s,true);
        if ($raw === false || strlen($raw) > self::MAX_BYTES || base64_encode($raw) !== $s) {
            throw new InvalidArgumentException('invalid_payload');
        }
        return $raw;
    }
    /** Render only schema-validated same-site links. Never insert raw HTML. */
    private static function displayBlocks(array $blocks, array $prior): string {
        if (!$blocks) { return '<p>لا توجد علاقات</p>'; }
        $html = '';
        foreach ($blocks as $key=>$block) {
            $oldCount = count($prior[$key]['articles'] ?? []);
            $html .= '<section><h4><a href="' . self::escape($block['detailUrl'])
                . '" target="_blank" rel="noopener noreferrer">' . self::escape($block['detailTitle'])
                . '</a> <small dir="ltr">' . self::escape(strtoupper($block['country'])) . '</small></h4><ul>';
            foreach ($block['articles'] as $index=>$article) {
                $html .= '<li><a href="' . self::escape($article['url'])
                    . '" target="_blank" rel="noopener noreferrer">' . self::escape($article['title'])
                    . '</a> — <strong>' . ($index < $oldCount ? 'معتمدة سابقًا' : 'إضافة مقترحة')
                    . '</strong></li>';
            }
            $html .= '</ul></section>';
        }
        return $html;
    }
    /** Render exact bytes safely; the editor must compare the two snapshots
     * and review the linked articles before confirming. No automatic approval.
     * The surrounding admin screen must send private/no-store headers.
     */
    public static function render(int $id, string $page, ?string $expected, string $next): string {
        self::validate($id,$page,$expected,$next);
        $preview = ATN_Reviewed_Coverage_Write::reviewPreview($page,$expected,$next);
        $prior = self::displayBlocks($preview['prior'], $preview['prior']);
        $candidate = self::displayBlocks($preview['candidate'], $preview['prior']);
        $review = ATN_Reviewed_Coverage_Write::reviewFingerprint($id,$page,$expected,$next);
        $fields = [
            'atn_coverage'=>'save_v1', 'archive'=>(string)$id, 'page'=>$page,
            'baseline'=>$expected === null ? '-' : base64_encode($expected),
            'candidate'=>base64_encode($next),
            'review'=>$review,
            'nonce'=>wp_create_nonce(ATN_Reviewed_Coverage_Write::nonceAction($id,$expected,$next,$review)),
        ];
        $html = '<form method="post" dir="rtl" lang="ar"><h2>مراجعة التغطيات الصحفية</h2>'
            . '<p>قارن العلاقات السابقة والمقترحة وافتح المقالات للتحقق من تطابق الموضوع والدولة قبل الاعتماد.</p>'
            . '<p>' . self::escape($page) . '</p><p>عدد الإضافات المقترحة: ' . $preview['count']
            . '</p><h3>العلاقات السابقة</h3>' . $prior
            . '<h3>العلاقات المقترحة</h3>' . $candidate;
        foreach ($fields as $key=>$value) {
            $html .= '<input type="hidden" name="' . $key . '" value="' . self::escape($value) . '">';
        }
        return $html . '<label><input type="checkbox" name="confirm" value="yes" required> راجعت العلاقات والمقالات وأعتمد هذه النسخة</label>'
            . '<p><button type="submit">حفظ العلاقات المعتمدة</button></p></form>';
    }

    /** Pass WordPress POST fields only, not a merge of GET and POST.
     * The protected screen must supply the archive selected on the server.
     * The writer independently verifies the snapshot nonce and database rows.
     */
    public static function submit(ATN_Reviewed_Coverage_Write $writer, string $method, int $selectedId, array $post): string {
        self::editor($selectedId);
        if ($method !== 'POST' || ($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' ||
            !empty($_SERVER['HTTP_X_HTTP_METHOD_OVERRIDE']) ||
            count($post) !== count(self::FIELDS) || array_diff(self::FIELDS,array_keys($post))) {
            throw new InvalidArgumentException('invalid_payload');
        }
        foreach ($post as $value) {
            if (!is_string($value)) { throw new InvalidArgumentException('invalid_payload'); }
        }
        if ($post['atn_coverage'] !== 'save_v1' || $post['confirm'] !== 'yes' ||
            $post['archive'] !== (string)$selectedId || strlen($post['page']) > 240 ||
            !preg_match('/^[a-f0-9]{64}$/D',$post['review']) || strlen($post['nonce']) > 256 || $post['nonce'] === '') {
            throw new InvalidArgumentException('invalid_payload');
        }
        // Base64 fields preserve exact JSON bytes through WordPress magic quotes.
        $expected = $post['baseline'] === '-' ? null : self::decode($post['baseline']);
        $next = self::decode($post['candidate']);
        self::validate($selectedId,$post['page'],$expected,$next);
        return $writer->save('POST',$selectedId,$post['page'],$expected,$next,$post['nonce'],$post['review']);
    }
}
