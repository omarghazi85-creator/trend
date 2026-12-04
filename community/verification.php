<?php
/**
 * Request-only public card verification service, not a registered endpoint.
 * The future HTTP adapter must pass the trusted request method and enforce
 * a persistent, atomic quota keyed by the requesting client, not by token.
 * Do not put tokens in analytics or expose account data. No scheduled work.
 */
declare(strict_types=1);
require_once __DIR__ . '/store.php';

final class ATN_Community_Verification {
    private ATN_Community_Store $store;
    private $quota;
    private $clock;

    public function __construct(ATN_Community_Store $store, callable $quota, callable $clock) {
        $this->store = $store;
        $this->quota = $quota;
        $this->clock = $clock;
    }

    // Every response, including failures, carries privacy/cache protections.
    // The HTTP adapter must forward these headers without modification.
    private function result(int $status, array $body): array {
        $headers = [
            'Cache-Control' => 'private, no-store, max-age=0',
            'X-Robots-Tag' => 'noindex, nofollow, noarchive',
            'Referrer-Policy' => 'no-referrer',
            'X-Content-Type-Options' => 'nosniff',
        ];
        if ($status === 405) { $headers['Allow'] = 'GET'; }
        return ['status' => $status, 'headers' => $headers, 'body' => $body];
    }

    public function verify(string $method, string $token): array {
        if ($method !== 'GET') {
            return $this->result(405, ['error' => 'method_not_allowed']);
        }
        // Malformed tokens cannot reach storage or invoke the quota adapter.
        if (strlen($token) !== 64 || !preg_match('/^[a-f0-9]{64}$/D', $token)) {
            return $this->result(404, ['error' => 'membership_not_found']);
        }
        try {
            // No token parameter: rotating tokens cannot create fresh quotas.
            if (($this->quota)() !== true) {
                return $this->result(429, ['error' => 'rate_limited']);
            }
            $now = ($this->clock)();
            if (!is_int($now) || $now < 1) { throw new RuntimeException('invalid_clock'); }
            $today = (new DateTimeImmutable('@' . $now))
                ->setTimezone(new DateTimeZone('Asia/Riyadh'))->format('Y-m-d');
            $member = $this->store->publicByToken($token, $today);
            if ($member === null) {
                return $this->result(404, ['error' => 'membership_not_found']);
            }
            // Explicit allowlist; expired and suspended cards remain verifiable.
            return $this->result(200, [
                'level' => $member['level'],
                'status' => $member['status'],
                'expires_on' => $member['expires_on'],
            ]);
        } catch (Throwable $e) {
            // Never expose SQL errors, tokens, identity or exception details.
            return $this->result(503, ['error' => 'verification_unavailable']);
        }
    }
}
