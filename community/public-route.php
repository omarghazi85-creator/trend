<?php
/**
 * Explicit, development-only public card REST adapter.
 * The QR landing page must pass its token in a JSON body, never in the URL.
 * Registration requires confirmed proxy topology and log/cache policy; this
 * file does not install tables, register hooks or enable any live endpoint.
 */
declare(strict_types=1);
require_once __DIR__ . '/wordpress.php';
require_once __DIR__ . '/client-address.php';

final class ATN_Community_Public_Route {
    private ATN_Community_WordPress $wordpress;
    private $resolveClient;
    private const NS = 'atn-community/v1';
    private const PATH = '/verify';

    // No default trust configuration. The future bootstrap supplies a resolver
    // bound to server-side configuration (never to REST parameters).
    public function __construct(ATN_Community_WordPress $wordpress, callable $resolveClient) {
        $this->wordpress = $wordpress;
        $this->resolveClient = $resolveClient;
    }

    public function register(): void {
        register_rest_route(self::NS, self::PATH, [
            'methods' => 'POST',
            'permission_callback' => '__return_true',
            'callback' => [$this, 'handle'],
        ]);
    }

    private function response(int $status, array $body): WP_REST_Response {
        $response = new WP_REST_Response($body, $status);
        $response->header('Cache-Control', 'private, no-store, max-age=0');
        $response->header('X-Robots-Tag', 'noindex, nofollow, noarchive');
        $response->header('Referrer-Policy', 'no-referrer');
        $response->header('X-Content-Type-Options', 'nosniff');
        if ($status === 405) { $response->header('Allow', 'POST'); }
        return $response;
    }

    public function handle(WP_REST_Request $request): WP_REST_Response {
        if ($request->get_method() !== 'POST' ||
            ($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
            return $this->response(405, ['error'=>'method_not_allowed']);
        }
        // Reject method overrides, JSONP, embedding and token-bearing query
        // strings. Allow only WordPress's exact plain-permalink routing key.
        $query = $request->get_query_params();
        if ($query !== [] && $query !== ['rest_route'=> '/' . self::NS . self::PATH]) {
            return $this->response(400, ['error'=>'invalid_payload']);
        }
        // PHP treats the nonempty string '0' as false. Reject every nonempty
        // override header explicitly, as the authenticated routes already do.
        $override = $request->get_header('X-HTTP-Method-Override');
        $body = $request->get_body();
        if ((is_string($override) && $override !== '') ||
            !$request->is_json_content_type() || strlen($body) > 256) {
            return $this->response(400, ['error'=>'invalid_payload']);
        }
        $data = $request->get_json_params();
        if (!is_array($data) || array_keys($data) !== ['token'] ||
            !is_string($data['token'])) {
            return $this->response(400, ['error'=>'invalid_payload']);
        }
        $token = $data['token'];
        if (!preg_match('/^[a-f0-9]{64}$/D', $token)) {
            return $this->response(404, ['error'=>'membership_not_found']);
        }
        // The browser sends one literal hexadecimal token. JSON decoding alone
        // silently collapses duplicate keys (including Unicode-escaped keys).
        // Require the unambiguous wire shape before any quota or DB access.
        // The interpolated token is already restricted to 64 lowercase hex digits.
        if (preg_match('/\A[ \t\r\n]*\{[ \t\r\n]*"token"[ \t\r\n]*:[ \t\r\n]*"' . $token . '"[ \t\r\n]*\}[ \t\r\n]*\z/', $body) !== 1) {
            return $this->response(400, ['error'=>'invalid_payload']);
        }
        try {
            $client = ($this->resolveClient)($_SERVER);
            if (!is_string($client) || !filter_var($client, FILTER_VALIDATE_IP)) {
                throw new RuntimeException('invalid_client_address');
            }
            // POST is a read-only transport to keep tokens out of ordinary URL
            // logs; the existing service retains its internal GET contract.
            $out = $this->wordpress->verification($client)->verify('GET', $token);
            return $this->response($out['status'], $out['body']);
        } catch (Throwable $e) {
            return $this->response(503, ['error'=>'verification_unavailable']);
        }
    }
}
