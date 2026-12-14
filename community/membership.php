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

    // ISO 3166-1 alpha-2 assigned codes, including territories. No remote lookup
    // or PHP intl dependency. This describes membership location, not citizenship.
    private const COUNTRY_CODES = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW';

    public static function validCountry(string $country): bool {
        return preg_match('/^[A-Z]{2}$/D', $country) === 1 &&
            strpos(' ' . self::COUNTRY_CODES . ' ', ' ' . $country . ' ') !== false;
    }

    private static function day(string $value): DateTimeImmutable {
        // Match the persisted MySQL DATE range and reject malformed input before PHP parsing.
        if (!preg_match('/^([0-9]{4})-[0-9]{2}-[0-9]{2}$/D', $value, $parts) || (int) $parts[1] < 1000) {
            throw new InvalidArgumentException('invalid_date');
        }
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
        if ($year > 9999) { throw new DomainException('membership_date_out_of_range'); }
        $month = (int) $date->format('m');
        $first = $date->setDate($year, $month, 1);
        return $first->setDate($year, $month, min((int) $date->format('d'), (int) $first->format('t')))->format('Y-m-d');
    }

    // Persisted validity must cover at least the first annual term, even
    // when a record is suspended or presented for public verification.
    public static function hasMinimumTerm(string $joinedOn, string $expiresOn): bool {
        try {
            self::day($expiresOn);
            return strcmp($expiresOn, self::anniversary($joinedOn)) >= 0;
        } catch (InvalidArgumentException | DomainException $e) {
            return false;
        }
    }

    // The initial revision is created only by issue(); a promotion, suspension
    // or renewal necessarily increments it. Reject inconsistent stored records
    // before certifying them or allowing a new decision to hide the inconsistency.
    public static function assertStoredRevisionState(array $member): void {
        $revision = $member['revision'] ?? null;
        if ((!is_int($revision) && (!is_string($revision) || !preg_match('/^[1-9][0-9]{0,15}$/D', $revision))) ||
            filter_var($revision, FILTER_VALIDATE_INT, ['options'=>['min_range'=>1,'max_range'=>9007199254740991]]) === false ||
            !in_array($member['level'] ?? null, self::LEVELS, true) ||
            !in_array($member['suspended'] ?? null, [0, 1, '0', '1', false, true], true) ||
            !is_string($member['joined_on'] ?? null) || !is_string($member['expires_on'] ?? null) ||
            !self::hasMinimumTerm($member['joined_on'], $member['expires_on'])) {
            throw new RuntimeException('invalid_membership_record');
        }
        if ((int) $revision === 1 && ($member['level'] !== 'reader' || (bool) $member['suspended'] ||
            $member['expires_on'] !== self::anniversary($member['joined_on']))) {
            throw new RuntimeException('invalid_membership_record');
        }
    }

    public static function issue(string $number, string $country, string $today): array {
        // Number allocation and uniqueness must be enforced in storage.
        if (!preg_match('/^AT-[0-9]{6,18}$/D', $number) || !self::validCountry($country)) {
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
        if (!is_string($member['joined_on'] ?? null) || !is_string($member['expires_on'] ?? null)) {
            throw new RuntimeException('invalid_membership_record');
        }
        $joined = self::day($member['joined_on']);
        $expires = self::day($member['expires_on']);
        if ($joined > $now || !self::hasMinimumTerm($member['joined_on'], $member['expires_on'])) {
            throw new RuntimeException('invalid_membership_record');
        }
        // Status is also called directly by renewal; do not coerce corrupt flags.
        if (!in_array($member['suspended'] ?? null, [0, 1, '0', '1', false, true], true)) {
            throw new RuntimeException('invalid_membership_record');
        }
        if ($member['suspended']) { return 'suspended'; }
        if ($now >= $expires) { return 'expired'; }
        if ($now->diff($expires)->days <= self::RENEWAL_WINDOW_DAYS) { return 'expiring'; }
        return 'active';
    }

    // Keep revisions within the safe integer range of the browser and persistence adapter.
    private static function nextRevision(int $revision): int {
        if ($revision < 1 || $revision >= 9007199254740991) {
            throw new DomainException('membership_revision_out_of_range');
        }
        return $revision + 1;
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
        $member['revision'] = self::nextRevision($member['revision']);
        return $member;
    }

    // This operation may only be exposed through an authorized admin adapter.
    public static function administrativeLevel(array $member, string $level, int $expectedRevision): array {
        if ($member['revision'] !== $expectedRevision) { throw new DomainException('stale_revision'); }
        if (!in_array($level, self::LEVELS, true)) { throw new InvalidArgumentException('invalid_level'); }
        if ($member['level'] !== $level) {
            $member['level'] = $level;
            $member['revision'] = self::nextRevision($member['revision']);
        }
        return $member;
    }

    // Only call after a token lookup. Explicit allowlist, never serialize a row.
    // Name and photo are intentionally omitted until a consent adapter exists.
    public static function publicProjection(array $member, string $today): array {
        // A column allowlist alone is not a value allowlist. Reject corrupt or
        // unexpected persisted values instead of certifying an unknown level
        // or interpreting an invalid suspension flag as an active membership.
        if (!in_array($member['level'] ?? null, self::LEVELS, true) ||
            !is_string($member['expires_on'] ?? null) ||
            !in_array($member['suspended'] ?? null, [0, 1, '0', '1', false, true], true)) {
            throw new RuntimeException('invalid_membership_record');
        }
        return [
            'level' => $member['level'],
            'status' => self::status($member, $today),
            'expires_on' => $member['expires_on'],
        ];
    }
}
