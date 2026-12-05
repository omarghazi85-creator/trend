<?php
/**
 * Request-only email ownership proof for community enrollment, PHP 7.4+.
 * Not registered as an endpoint and does not send mail or schedule tasks.
 * The eventual WordPress adapter must supply the authenticated account ID,
 * current account email, server clock and a dedicated server-only secret.
 * Require CSRF protection, rate limiting and explicit user confirmation before
 * issuing a membership. Never log proofs or put them in analytics/referrers.
 */
declare(strict_types=1);
require_once __DIR__ . '/store.php';

final class ATN_Community_Email_Proof {
    private const TTL = 900;
    private string $secret;

    public function __construct(string $secret) {
        if (strlen($secret) < 32) {
            throw new InvalidArgumentException('invalid_proof_secret');
        }
        $this->secret = $secret;
    }

    private function identity(int $userId, string $email, string $country): array {
        $email = trim($email);
        if ($userId < 1 || strlen($email) > 254 || !filter_var($email, FILTER_VALIDATE_EMAIL)
            || !ATN_Community_Membership::validCountry($country)) {
            throw new InvalidArgumentException('invalid_proof_identity');
        }
        // Preserve local-part case; normalize only the case-insensitive domain.
        $at = strrpos($email, '@');
        $email = substr($email, 0, $at + 1) . strtolower(substr($email, $at + 1));
        return [$userId, $email, $country];
    }

    private function signature(array $identity, string $body): string {
        return hash_hmac('sha256', "atn-community-enrollment-v1\n" .
            implode("\n", $identity) . "\n" . $body, $this->secret);
    }

    // Deliver the returned proof only to the current email address, never to
    // the requesting browser. Transport and rate limits belong to the adapter.
    public function create(int $userId, string $email, string $country, int $now): string {
        $identity = $this->identity($userId, $email, $country);
        if ($now < 1 || $now > 9999999999 - self::TTL) {
            throw new InvalidArgumentException('invalid_proof_time');
        }
        $body = $now . '.' . bin2hex(random_bytes(16));
        return $body . '.' . $this->signature($identity, $body);
    }

    public function valid(string $proof, int $userId, string $email, string $country, int $now): bool {
        // Bound the input before parsing, HMAC or any database access.
        if (strlen($proof) > 108 || !preg_match('/^([1-9][0-9]{0,9})\.([a-f0-9]{32})\.([a-f0-9]{64})$/D', $proof, $m)) {
            return false;
        }
        $issued = (int) $m[1];
        if ($now < $issued || $now - $issued >= self::TTL) { return false; }
        try {
            $identity = $this->identity($userId, $email, $country);
        } catch (InvalidArgumentException $e) {
            return false;
        }
        return hash_equals($this->signature($identity, $m[1] . '.' . $m[2]), $m[3]);
    }

    // A valid proof can be replayed only for the same account, current email
    // and country within its short lifetime. Issuance is idempotent by owner:
    // replay cannot allocate a new number, renew, or change the membership.
    public function confirmEnrollment(ATN_Community_Store $store, string $proof,
        int $userId, string $email, string $country, int $now): array {
        if (!$this->valid($proof, $userId, $email, $country, $now)) {
            throw new DomainException('invalid_email_proof');
        }
        $today = (new DateTimeImmutable('@' . $now))
            ->setTimezone(new DateTimeZone('Asia/Riyadh'))->format('Y-m-d');
        return $store->issueForVerifiedOwner($userId, $country, $today);
    }
}
