<?php
/**
 * Development-only WP Tools screen for reviewed coverage. Register explicitly
 * from admin_menu in an isolated environment; never included by live plugin.
 * The resolver must supply an existing server-side reviewed proposal and its
 * current authoritative baseline. No user-provided candidate import or scan.
 */
declare(strict_types=1);
require_once __DIR__ . '/coverage-form.php';

final class ATN_Reviewed_Coverage_Screen {
    private const SLUG = 'atn-reviewed-coverage';
    private ATN_Reviewed_Coverage_Write $writer;
    private $resolve;
    private array $response = [];
    public function __construct(ATN_Reviewed_Coverage_Write $writer, callable $resolve) {
        $this->writer = $writer;
        $this->resolve = $resolve;
    }
    private static function result(int $status, string $html): array {
        return ['status'=>$status,'html'=>$html];
    }
    private static function error(int $status, string $message): array {
        return self::result($status, '<p role="alert">' . $message . '</p>');
    }
    private static function permitted(): bool {
        return is_user_logged_in() && wp_get_session_token() !== '' &&
            current_user_can('edit_others_posts');
    }
    public function handle(string $method, array $query, array $post): array {
        if (!self::permitted()) { return self::error(403,'غير مصرح بالوصول إلى المراجعة التحريرية.'); }
        if (!in_array($method,['GET','POST'],true) ||
            ($_SERVER['REQUEST_METHOD'] ?? '') !== $method ||
            !empty($_SERVER['HTTP_X_HTTP_METHOD_OVERRIDE'])) {
            return self::error(405,'طريقة الطلب غير مسموحة.');
        }
        if (($query['page'] ?? null) !== self::SLUG ||
            array_diff(array_keys($query),['page','archive']) || ($method === 'GET' && $post)) {
            return self::error(400,'طلب غير صالح.');
        }
        if (!array_key_exists('archive',$query) && $method === 'GET') {
            return self::result(200,'<form method="get"><input type="hidden" name="page" value="atn-reviewed-coverage">' .
                '<label>معرّف صفحة الأرشيف <input name="archive" type="number" min="1" max="2147483647" required></label>' .
                '<button type="submit">فتح المقترح المحفوظ</button></form>');
        }
        $rawId = $query['archive'] ?? null;
        if (!is_string($rawId) || !preg_match('/^[1-9][0-9]{0,9}$/D',$rawId) ||
            (float)$rawId > 2147483647) {
            return self::error(400,'معرّف الأرشيف غير صالح.');
        }
        $id = (int)$rawId;
        if (!current_user_can('edit_post',$id)) { return self::error(403,'غير مصرح بتعديل هذه الصفحة.'); }
        try {
            $proposal = ($this->resolve)($id);
            if ($proposal === null) { return self::error(404,'لا يوجد مقترح محفوظ لهذه الصفحة.'); }
            if (!is_array($proposal) || !isset($proposal['page'],$proposal['next']) ||
                !array_key_exists('expected',$proposal) ||
                !is_string($proposal['page']) || !is_string($proposal['next']) ||
                ($proposal['expected'] !== null && !is_string($proposal['expected']))) {
                throw new RuntimeException('invalid_server_proposal');
            }
            $page = $proposal['page'];
            $expected = $proposal['expected'];
            $next = $proposal['next'];
            // Bound the server proposal before any encoding or rendering.
            if (strlen($page) > 240 || strlen($next) > 262144 ||
                ($expected !== null && strlen($expected) > 262144)) {
                throw new RuntimeException('invalid_server_proposal');
            }
            if ($method === 'GET') {
                return self::result(200, ATN_Reviewed_Coverage_Form::render($id,$page,$expected,$next));
            }
            // The candidate and baseline are fetched again on POST. A stale
            // screen cannot apply even a previously valid nonce for older bytes.
            if (($post['archive'] ?? null) !== (string)$id ||
                ($post['page'] ?? null) !== $page ||
                ($post['baseline'] ?? null) !== ($expected === null ? '-' : base64_encode($expected)) ||
                ($post['candidate'] ?? null) !== base64_encode($next)) {
                return self::error(409,'تغير المقترح أو العلاقات الحالية. افتح المراجعة من جديد.');
            }
            $outcome = ATN_Reviewed_Coverage_Form::submit($this->writer,$method,$id,$post);
            return self::result(200,'<p role="status">' .
                ($outcome === 'saved' ? 'حُفظت العلاقات المعتمدة.' : 'لا توجد إضافات جديدة للحفظ.') . '</p>');
        } catch (InvalidArgumentException $e) {
            return self::error(400,'بيانات المراجعة غير صالحة.');
        } catch (DomainException $e) {
            $code = $e->getMessage();
            if (in_array($code,['editor_required','invalid_review'],true)) {
                return self::error(403,'تعذر التحقق من الصلاحية أو الاعتماد.');
            }
            if (in_array($code,['stale_archive_item','stale_article','stale_metadata','invalid_archive',
                'non_additive_snapshot','addition_limit'],true)) {
                return self::error(409,'تعذر اعتماد العلاقات الحالية. أعد فتح المراجعة.');
            }
        } catch (Throwable $e) {
            // Never return exception messages, raw proposals or database errors.
        }
        return self::error(503,'المراجعة غير متاحة الآن.');
    }
    /** Call on admin_menu only in the isolated development bootstrap. */
    public function register(): void {
        $hook = add_management_page('مراجعة التغطيات الصحفية','مراجعة التغطيات الصحفية',
            'edit_others_posts',self::SLUG,[$this,'display']);
        if (is_string($hook) && $hook !== '') {
            add_action('load-' . $hook,[$this,'load']);
        }
    }
    /** WP load hook runs before the admin header is emitted. */
    public function load(): void {
        $this->response = $this->handle($_SERVER['REQUEST_METHOD'] ?? '',$_GET,$_POST);
        status_header($this->response['status']);
        nocache_headers();
        header('Cache-Control: private, no-store, max-age=0',true);
        header('X-Robots-Tag: noindex, nofollow, noarchive',true);
        header('Referrer-Policy: no-referrer',true);
        header('X-Content-Type-Options: nosniff',true);
    }
    public function display(): void {
        if (!self::permitted() || !$this->response) { return; }
        echo '<div class="wrap" lang="ar" dir="rtl"><h1>مراجعة التغطيات الصحفية</h1>' .
            $this->response['html'] . '</div>';
    }
}
