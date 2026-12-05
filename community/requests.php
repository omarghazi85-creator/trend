<?php
/**
 * Request-only membership application service. Not a registered endpoint.
 * The WordPress adapter must derive actor/email from its authenticated session,
 * verify action-specific CSRF tokens, enforce persistent atomic quotas and
 * use the site's approved mail transport. No jobs, cron, or live installation.
 */
declare(strict_types=1);
require_once __DIR__ . '/email-proof.php';

final class ATN_Community_Requests {
    private ATN_Community_Store $store;
    private ATN_Community_Email_Proof $proof;
    private $actor;
    private $csrf;
    private $quota;
    private $deliver;
    private $clock;

    public function __construct(ATN_Community_Store $store, ATN_Community_Email_Proof $proof,
        callable $actor, callable $csrf, callable $quota, callable $deliver, callable $clock) {
        $this->store = $store;
        $this->proof = $proof;
        $this->actor = $actor;
        $this->csrf = $csrf;
        $this->quota = $quota;
        $this->deliver = $deliver;
        $this->clock = $clock;
    }

    private function identity(): array {
        $actor = ($this->actor)();
        if (!is_array($actor) || !isset($actor['id'], $actor['email'])
            || !is_int($actor['id']) || $actor['id'] < 1
            || !is_string($actor['email']) || strlen($actor['email']) > 254
            || !filter_var($actor['email'], FILTER_VALIDATE_EMAIL)) {
            throw new DomainException('authentication_required');
        }
        return $actor;
    }

    private function mutation(string $method, string $action, string $nonce): array {
        if ($method !== 'POST') { throw new DomainException('method_not_allowed'); }
        $actor = $this->identity();
        if (strlen($nonce) > 256 || $nonce === '' ||
            ($this->csrf)($actor['id'], $action, $nonce) !== true) {
            throw new DomainException('invalid_csrf');
        }
        // A false result or a failure from the quota adapter must fail closed.
        if (($this->quota)($actor['id'], $action) !== true) {
            throw new DomainException('rate_limited');
        }
        return $actor;
    }

    private function now(): int {
        $now = ($this->clock)();
        if (!is_int($now) || $now < 1) { throw new RuntimeException('invalid_clock'); }
        return $now;
    }

    private function today(int $now): string {
        return (new DateTimeImmutable('@' . $now))
            ->setTimezone(new DateTimeZone('Asia/Riyadh'))->format('Y-m-d');
    }

    // The delivery callback receives the account's own email and proof only.
    // Never return the proof to the browser or include it in logs/analytics.
    public function requestProof(string $method, string $nonce, string $country): array {
        $actor = $this->mutation($method, 'enrollment_request', $nonce);
        if (!ATN_Community_Membership::validCountry($country)) {
            throw new InvalidArgumentException('invalid_country');
        }
        if ($this->store->findForOwner($actor['id']) !== null) {
            return ['status' => 'already_member'];
        }
        $proof = $this->proof->create($actor['id'], $actor['email'], $country, $this->now());
        if (($this->deliver)($actor['email'], $proof) !== true) {
            throw new RuntimeException('delivery_failed');
        }
        return ['status' => 'verification_requested'];
    }

    public function confirm(string $method, string $nonce, string $country, string $proof): array {
        $actor = $this->mutation($method, 'enrollment_confirm', $nonce);
        $now = $this->now();
        $member = $this->proof->confirmEnrollment($this->store, $proof,
            $actor['id'], $actor['email'], $country, $now);
        return $this->ownerView($member, $now);
    }

    public function view(): ?array {
        $actor = $this->identity();
        // The authenticated read also issues action nonces. Bound repeated
        // lookups before reaching membership storage, with the existing quota.
        if (($this->quota)($actor['id'], 'membership_view') !== true) {
            throw new DomainException('rate_limited');
        }
        $member = $this->store->findForOwner($actor['id']);
        return $member === null ? null : $this->ownerView($member, $this->now());
    }

    public function renew(string $method, string $nonce, int $revision): array {
        $actor = $this->mutation($method, 'membership_renew', $nonce);
        if ($revision < 1) { throw new InvalidArgumentException('invalid_revision'); }
        $now = $this->now();
        return $this->ownerView($this->store->renewForOwner($actor['id'],
            $this->today($now), $revision), $now);
    }

    // Only the authenticated owner may receive the token used for their card.
    private function ownerView(array $member, int $now): array {
        $view = array_intersect_key($member, array_flip([
            'number','country','level','joined_on','expires_on','verification_token','revision'
        ]));
        $view['status'] = ATN_Community_Membership::status($member, $this->today($now));
        $view['can_renew'] = in_array($view['status'], ['expiring','expired'], true);
        return $view;
    }
}
