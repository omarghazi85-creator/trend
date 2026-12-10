<?php
/**
 * Explicit, development-only WordPress REST routes for the member dashboard.
 * No automatic hooks or installation. Register only on rest_api_init after
 * approved schema installation and release. Public verification is deliberately
 * separate until the trusted proxy and token-log policy have been verified.
 */
declare(strict_types=1);
require_once __DIR__ . '/wordpress.php';

final class ATN_Community_Owner_Routes {
    private ATN_Community_Requests $requests;
    private const NS = 'atn-community/v1';
    private const ACTIONS = [
        'enrollment_request' => ['nonce','country'],
        'enrollment_confirm' => ['nonce','country','proof'],
        'membership_renew' => ['nonce','revision'],
    ];

    public function __construct(ATN_Community_WordPress $wordpress) {
        $this->requests = $wordpress->requests();
    }

    // Require an actual cookie session and REST CSRF nonce in addition to the
    // action nonce enforced by the request service. No app-password fallback.
    public static function permitted(WP_REST_Request $request): bool {
        $nonce = $request->get_header('X-WP-Nonce');
        return is_user_logged_in() && wp_get_session_token() !== '' &&
            is_string($nonce) && $nonce !== '' && strlen($nonce) <= 256 &&
            wp_verify_nonce($nonce, 'wp_rest') !== false;
    }

    public function register(): void {
        register_rest_route(self::NS, '/membership', [
            'methods' => 'GET',
            'permission_callback' => [self::class, 'permitted'],
            'callback' => fn(WP_REST_Request $r) => $this->handle('view', $r),
        ]);
        foreach (array_keys(self::ACTIONS) as $action) {
            register_rest_route(self::NS, '/' . str_replace('_', '-', $action), [
                'methods' => 'POST',
                'permission_callback' => [self::class, 'permitted'],
                'callback' => fn(WP_REST_Request $r) => $this->handle($action, $r),
            ]);
        }
    }

    private function respond(int $status, array $data): WP_REST_Response {
        $response = new WP_REST_Response($data, $status);
        $response->header('Cache-Control', 'private, no-store, max-age=0');
        $response->header('X-Robots-Tag', 'noindex, nofollow, noarchive');
        $response->header('Referrer-Policy', 'no-referrer');
        $response->header('X-Content-Type-Options', 'nosniff');
        return $response;
    }

    // A decoded JSON object silently collapses repeated keys, including
    // Unicode-escaped aliases. Owner mutations accept only the literal flat
    // field names of our browser protocol, once each, in any order.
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

    private function payload(string $action, WP_REST_Request $r): array {
        if (!$r->is_json_content_type() || strlen($r->get_body()) > 2048) {
            throw new InvalidArgumentException('invalid_payload');
        }
        $data = $r->get_json_params();
        $keys = self::ACTIONS[$action];
        if (!is_array($data) || count($data) !== count($keys) ||
            array_diff($keys, array_keys($data)) || !self::validWire($r->get_body(), $keys)) {
            throw new InvalidArgumentException('invalid_payload');
        }
        if (!is_string($data['nonce']) || $data['nonce'] === '' || strlen($data['nonce']) > 256) {
            throw new InvalidArgumentException('invalid_payload');
        }
        if (isset($data['country']) || in_array('country', $keys, true)) {
            if (!is_string($data['country']) || !ATN_Community_Membership::validCountry($data['country'])) {
                throw new InvalidArgumentException('invalid_payload');
            }
        }
        if (in_array('proof', $keys, true) && (!is_string($data['proof']) ||
            strlen($data['proof']) > 108)) {
            throw new InvalidArgumentException('invalid_payload');
        }
        if (in_array('revision', $keys, true) && (!is_int($data['revision']) || $data['revision'] < 1)) {
            throw new InvalidArgumentException('invalid_payload');
        }
        return $data;
    }

    public function handle(string $action, WP_REST_Request $request): WP_REST_Response {
        if (!self::permitted($request)) {
            return $this->respond(403, ['error'=>'authentication_required']);
        }
        if ($action !== 'view' && !isset(self::ACTIONS[$action])) {
            return $this->respond(404, ['error'=>'unknown_action']);
        }
        $method = $action === 'view' ? 'GET' : 'POST';
        if ($request->get_method() !== $method || ($_SERVER['REQUEST_METHOD'] ?? '') !== $method) {
            return $this->respond(405, ['error'=>'method_not_allowed']);
        }
        // Keep proofs, revisions and action nonces out of URLs and reject
        // JSONP, REST embedding and method overrides before accessing storage.
        $query = $request->get_query_params();
        $path = '/' . self::NS . '/' . ($action === 'view' ? 'membership' : str_replace('_', '-', $action));
        $override = $request->get_header('X-HTTP-Method-Override');
        if (($query !== [] && $query !== ['rest_route'=>$path]) ||
            (is_string($override) && $override !== '') ||
            ($method === 'GET' && ($request->get_body() ?? '') !== '')) {
            return $this->respond(400, ['error'=>'invalid_payload']);
        }
        try {
            if ($action === 'view') {
                $member = $this->requests->view();
                $nonces = [];
                foreach (array_keys(self::ACTIONS) as $name) {
                    $nonces[$name] = wp_create_nonce('atn_community_' . $name);
                }
                return $this->respond(200, ['member'=>$member,'nonces'=>$nonces]);
            }
            $d = $this->payload($action, $request);
            if ($action === 'enrollment_request') {
                $out = $this->requests->requestProof('POST', $d['nonce'], $d['country']);
            } elseif ($action === 'enrollment_confirm') {
                $out = $this->requests->confirm('POST', $d['nonce'], $d['country'], $d['proof']);
            } else {
                $out = $this->requests->renew('POST', $d['nonce'], $d['revision']);
            }
            return $this->respond(200, $out);
        } catch (InvalidArgumentException $e) {
            return $this->respond(400, ['error'=>'invalid_payload']);
        } catch (DomainException $e) {
            $known = [
                'authentication_required'=>403, 'invalid_csrf'=>403,
                'rate_limited'=>429, 'invalid_email_proof'=>400,
                'membership_not_found'=>404, 'stale_revision'=>409,
                'renewal_not_available'=>409,
            ];
            if (isset($known[$e->getMessage()])) {
                return $this->respond($known[$e->getMessage()], ['error'=>$e->getMessage()]);
            }
        } catch (Throwable $e) {
            // Never expose tokens, email addresses or SQL/error details.
        }
        return $this->respond(503, ['error'=>'community_unavailable']);
    }
}
