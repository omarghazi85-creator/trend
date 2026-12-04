<?php
/**
 * Community membership domain rules, PHP 7.4+.
 * Development-only: not loaded by the archive plugin or a public endpoint.
 * Storage, authentication, authorization and atomic writes are adapter concerns.
 */
declare(strict_types=1);

final class ATN_Community_Membership {
    public const LEVELS = ['reader', 'participant', 'contributor', 'distinguished', 'honorary'];
    public const RENEWAL_WINDOW_DAYS = 30;

    private static function day(string $value): DateTimeImmutable {
        $date = DateTimeImmutable::createFromFormat('!Y-m-d', $value, new DateTimeZone('Asia/Riyadh'));
        if (!$date || $date->format('Y-m-d') !== $value) {
            throw new InvalidArgumentException('invalid_date');
        }
        return $date;
    }

    // Clamp February 29 to February 28 rather than PHP's March overflow.
    public static function anniversary(string $value): string {
        $date = self::day($value);
        $year = (int) $date->format('Y') + 1;
        $month = (int) $date->format('m');
        $first = $date->setDate($year, $month, 1);
        return $first->setDate($year, $month, min((int) $date->format('d'), (int) $first->format('t')))->format('Y-m-d');
    }

    public static function issue(string $number, string $country, string $today): array {
        // Number allocation and uniqueness must be enforced in storage.
        if (!preg_match('/^AT-[0-9]{6,18}$/D', $number) || !preg_match('/^[A-Z]{2}$/D', $country)) {
            throw new InvalidArgumentException('invalid_membership_identity');
        }
        self::day($today);
        return [
            'number' => $number,
            'country' => $country,
            'level' => 'reader',
            'joined_on' => $today,
            'expires_on' => self::anniversary($today),
            'suspended' => false,
            'verification_token' => bin2hex(random_bytes(32)),
            'revision' => 1,
        ];
    }

    // The anniversary date itself is the first expired day.
    public static function status(array $member, string $today): string {
        $now = self::day($today);
        $expires = self::day($member['expires_on']);
        if ($member['suspended']) { return 'suspended'; }
        if ($now >= $expires) { return 'expired'; }
        if ($now->diff($expires)->days <= self::RENEWAL_WINDOW_DAYS) { return 'expiring'; }
        return 'active';
    }

    // The persistence adapter must compare-and-swap the revision atomically.
    // No expiry updates, jobs, or DB requests are performed by these rules.
    public static function renew(array $member, string $today, int $expectedRevision): array {
        if ($member['revision'] !== $expectedRevision) { throw new DomainException('stale_revision'); }
        $status = self::status($member, $today);
        if ($status !== 'expiring' && $status !== 'expired') {
            throw new DomainException('renewal_not_available');
        }
        $base = $status === 'expired' ? $today : $member['expires_on'];
        $member['expires_on'] = self::anniversary($base);
        $member['revision']++;
        return $member;
    }

    // This operation may only be exposed through an authorized admin adapter.
    public static function administrativeLevel(array $member, string $level, int $expectedRevision): array {
        if ($member['revision'] !== $expectedRevision) { throw new DomainException('stale_revision'); }
        if (!in_array($level, self::LEVELS, true)) { throw new InvalidArgumentException('invalid_level'); }
        if ($member['level'] !== $level) {
            $member['level'] = $level;
            $member['revision']++;
        }
        return $member;
    }

    // Only call after a token lookup. Explicit allowlist, never serialize a row.
    // Name and photo are intentionally omitted until a consent adapter exists.
    public static function publicProjection(array $member, string $today): array {
        return [
            'level' => $member['level'],
            'status' => self::status($member, $today),
            'expires_on' => $member['expires_on'],
        ];
    }
}
