<?php
/**
 * Explicit WordPress wiring for community services, PHP 7.4+.
 * Development only. Nothing runs when this file is included; the eventual
 * community-only controller must construct it after WordPress authentication.
 * No hooks, endpoint registration, DDL, role changes or scheduled work.
 */
declare(strict_types=1);
require_once __DIR__ . '/requests.php';
require_once __DIR__ . '/verification.php';
require_once __DIR__ . '/quota.php';

final class ATN_Community_WordPress {
    private ATN_Community_Store $store;
    private ATN_Community_Quota $quota;
    private ATN_Community_Email_Proof $proof;
    private int $now;

    public function __construct($wpdb, int $now) {
        if ($now < 1) { throw new InvalidArgumentException('invalid_clock'); }
        $salt = wp_salt('auth');
        if (!is_string($salt) || strlen($salt) < 32) {
            throw new RuntimeException('community_secret_unavailable');
        }
        $this->now = $now;
        $this->store = new ATN_Community_Store($wpdb);
        // Independent, domain-separated keys; never send the salt or keys to users.
        $this->quota = new ATN_Community_Quota($wpdb, hash_hmac('sha256', 'atn-community-quota-v1', $salt, true));
        $this->proof = new ATN_Community_Email_Proof(hash_hmac('sha256', 'atn-community-proof-v1', $salt, true));
    }

    // Use cookie-authenticated session only. An application password or a
    // caller-provided user ID is not sufficient for membership mutations.
    private static function actor(): ?array {
        if (!is_user_logged_in() || wp_get_session_token() === '') { return null; }
        $user = wp_get_current_user();
        if (!$user instanceof WP_User || !$user->exists()) { return null; }
        return ['id'=>(int) $user->ID, 'email'=>(string) $user->user_email];
    }

    public function requests(): ATN_Community_Requests {
        return new ATN_Community_Requests(
            $this->store,
            $this->proof,
            static fn() => self::actor(),
            static function(int $id, string $action, string $nonce): bool {
                $actor = self::actor();
                return $actor !== null && $actor['id'] === $id &&
                    wp_verify_nonce($nonce, 'atn_community_' . $action) !== false;
            },
            fn(int $id, string $action): bool => $this->quota->forOwner($id, $action, $this->now),
            static function(string $email, string $proof): bool {
                // The address comes exclusively from the authenticated account.
                // Plain text avoids tracking links and token-bearing URL logs.
                return wp_mail(
                    $email,
                    'تأكيد عضوية مجتمع الترند العربي',
                    "لتأكيد عضويتك، انسخ رمز التحقق التالي إلى صفحة التسجيل. صالح لمدة 15 دقيقة.\n\n" .
                    $proof . "\n\nإذا لم تطلب العضوية، تجاهل هذه الرسالة.",
                    ['Content-Type: text/plain; charset=UTF-8']
                ) === true;
            },
            fn(): int => $this->now
        );
    }

    // Controller must supply the actual trusted peer from server context.
    // Never read X-Forwarded-For or a client-provided header here. If there is
    // a reverse proxy, the trusted address resolution must be verified before
    // enabling this path in production.
    public function verification(string $trustedPeer): ATN_Community_Verification {
        return new ATN_Community_Verification(
            $this->store,
            fn(): bool => $this->quota->forPublicClient($trustedPeer, $this->now),
            fn(): int => $this->now
        );
    }
}
