<?php
/**
 * Development-only REST adapter for existing administrator services.
 * Register explicitly at approved launch, never during ordinary page requests.
 */
declare(strict_types=1);
require_once __DIR__ . '/admin.php';
require_once __DIR__ . '/admin-read.php';

final class ATN_Community_Admin_Routes {
    private ATN_Community_Admin $admin;
    private ATN_Community_Admin_Read $read;
    private const NS = 'atn-community/v1';
    private const ROUTES = [
        'members' => ['/admin/members', 'GET'],
        'find' => ['/admin/members/(?P<number>AT-[0-9]{6,18})', 'GET'],
        'history' => ['/admin/members/(?P<number>AT-[0-9]{6,18})/history', 'GET'],
        'decision' => ['/admin/decision', 'POST'],
    ];

    public function __construct($wpdb, int $now) {
        $this->admin = ATN_Community_Admin::wordpress($wpdb, $now);
        $this->read = ATN_Community_Admin_Read::wordpress($wpdb, $now);
    }

    public static function permitted(WP_REST_Request $request): bool {
        $nonce = $request->get_header('X-WP-Nonce');
        return is_user_logged_in() && wp_get_session_token() !== '' &&
            current_user_can('manage_options') && is_string($nonce) &&
            $nonce !== '' && strlen($nonce) <= 256 &&
            wp_verify_nonce($nonce, 'wp_rest') !== false;
    }

    public function register(): void {
        foreach (self::ROUTES as $action => [$path, $method]) {
            register_rest_route(self::NS, $path, [
                'methods'=>$method,
                'permission_callback'=>[self::class, 'permitted'],
                'callback'=>fn(WP_REST_Request $r) => $this->handle($action, $r),
            ]);
        }
    }

    private function respond(int $status, array $body): WP_REST_Response {
        $r = new WP_REST_Response($body, $status);
        $r->header('Cache-Control', 'private, no-store, max-age=0');
        $r->header('X-Robots-Tag', 'noindex, nofollow, noarchive');
        $r->header('Referrer-Policy', 'no-referrer');
        $r->header('X-Content-Type-Options', 'nosniff');
        return $r;
    }

    private function integer($v, int $min, int $max): int {
        if (!is_int($v) && (!is_string($v) || !preg_match('/^(0|[1-9][0-9]{0,18})$/D', $v))) {
            throw new InvalidArgumentException('invalid_payload');
        }
        $n = filter_var($v, FILTER_VALIDATE_INT, ['options'=>['min_range'=>$min,'max_range'=>$max]]);
        if ($n === false) { throw new InvalidArgumentException('invalid_payload'); }
        return $n;
    }

    private function readRequest(string $action, WP_REST_Request $r): array {
        $q = $r->get_query_params();
        // WordPress plain-permalink routing uses rest_route as transport.
        unset($q['rest_route']);
        $allowed = $action === 'members' ? ['after','limit'] :
            ($action === 'history' ? ['after_revision','limit'] : []);
        if (array_diff(array_keys($q), $allowed) || ($r->get_body() ?? '') !== '') {
            throw new InvalidArgumentException('invalid_payload');
        }
        if ($action === 'members') {
            $after = $q['after'] ?? null;
            if (array_key_exists('after', $q) && !is_string($after)) {
                throw new InvalidArgumentException('invalid_payload');
            }
            $page = $this->read->members($after, $this->integer($q['limit'] ?? 20, 1, 20));
            $page['decision_nonce'] = wp_create_nonce('atn_community_admin_decision');
            return $page;
        }
        $number = $r->get_url_params()['number'] ?? null;
        if (!is_string($number)) { throw new InvalidArgumentException('invalid_payload'); }
        if ($action === 'history') {
            return $this->read->history($number, $this->integer($q['after_revision'] ?? 0, 0, PHP_INT_MAX),
                $this->integer($q['limit'] ?? 20, 1, 20));
        }
        $member = $this->read->find($number);
        if ($member === null) { throw new DomainException('membership_not_found'); }
        // Exact authorized lookup can prepare a decision without listing other members.
        return ['member'=>$member,'decision_nonce'=>wp_create_nonce('atn_community_admin_decision')];
    }

    // Refuse duplicate or escaped aliases of decision fields before any write.
    private static function validWire(string $body, array $keys): bool {
        $pattern = <<<'REGEX'
~\G(?:\A[ \t\r\n]*\{|,)[ \t\r\n]*"([a-z_]+)"[ \t\r\n]*:[ \t\r\n]*(?:"(?:[^"\\\x00-\x1f]|\\.)*"|[1-9][0-9]*)[ \t\r\n]*~s
REGEX;
        $count = preg_match_all($pattern, $body, $fields, PREG_OFFSET_CAPTURE);
        if ($count !== count($keys)) { return false; }
        $seen = array_column($fields[1], 0);
        $last = $fields[0][$count - 1];
        return count(array_unique($seen)) === $count && !array_diff($keys, $seen) &&
            preg_match('/\A\}[ \t\r\n]*\z/', substr($body, $last[1] + strlen($last[0]))) === 1;
    }

    private function decision(WP_REST_Request $r): array {
        $q = $r->get_query_params();
        unset($q['rest_route']);
        if ($q || !$r->is_json_content_type() || strlen($r->get_body()) > 2048) {
            throw new InvalidArgumentException('invalid_payload');
        }
        $d = $r->get_json_params();
        $required = ['nonce','number','revision','action'];
        if (!is_array($d) || array_diff($required, array_keys($d)) ||
            array_diff(array_keys($d), array_merge($required, ['level']))) {
            throw new InvalidArgumentException('invalid_payload');
        }
        $keys = array_key_exists('level', $d) ? array_merge($required, ['level']) : $required;
        if (!self::validWire($r->get_body(), $keys)) {
            throw new InvalidArgumentException('invalid_payload');
        }
        foreach (['nonce','number','action'] as $key) {
            if (!is_string($d[$key])) { throw new InvalidArgumentException('invalid_payload'); }
        }
        if (!is_int($d['revision']) || (array_key_exists('level', $d) && !is_string($d['level']))) {
            throw new InvalidArgumentException('invalid_payload');
        }
        return $this->admin->decide('POST', $d['nonce'], $d['number'], $d['revision'],
            $d['action'], $d['level'] ?? null);
    }

    public function handle(string $action, WP_REST_Request $r): WP_REST_Response {
        if (!self::permitted($r)) { return $this->respond(403, ['error'=>'administrator_required']); }
        if (!isset(self::ROUTES[$action])) { return $this->respond(404, ['error'=>'unknown_action']); }
        $method = self::ROUTES[$action][1];
        if ($r->get_method() !== $method || ($_SERVER['REQUEST_METHOD'] ?? '') !== $method) {
            return $this->respond(405, ['error'=>'method_not_allowed']);
        }
        // Reject transport overrides and mismatched plain-permalink routing.
        // In particular, a read request must not become an admin mutation.
        $override = $r->get_header('X-HTTP-Method-Override');
        $query = $r->get_query_params();
        if ((is_string($override) && $override !== '') || array_key_exists('_method', $query)) {
            return $this->respond(400, ['error'=>'invalid_payload']);
        }
        if (array_key_exists('rest_route', $query)) {
            $path = '/' . self::NS . self::ROUTES[$action][0];
            if ($action === 'find' || $action === 'history') {
                $number = $r->get_url_params()['number'] ?? null;
                if (!is_string($number) || !preg_match('/^AT-[0-9]{6,18}$/D', $number)) {
                    return $this->respond(400, ['error'=>'invalid_payload']);
                }
                $path = str_replace('(?P<number>AT-[0-9]{6,18})', $number, $path);
            }
            if ($query['rest_route'] !== $path) {
                return $this->respond(400, ['error'=>'invalid_payload']);
            }
        }
        try {
            return $this->respond(200, $action === 'decision' ? $this->decision($r) : $this->readRequest($action, $r));
        } catch (InvalidArgumentException $e) {
            return $this->respond(400, ['error'=>'invalid_payload']);
        } catch (DomainException $e) {
            $statuses = ['administrator_required'=>403, 'invalid_csrf'=>403,
                'membership_not_found'=>404, 'stale_revision'=>409];
            if (isset($statuses[$e->getMessage()])) {
                return $this->respond($statuses[$e->getMessage()], ['error'=>$e->getMessage()]);
            }
        } catch (Throwable $e) {
            // Never disclose database errors or private member attributes.
        }
        return $this->respond(503, ['error'=>'community_unavailable']);
    }
}
