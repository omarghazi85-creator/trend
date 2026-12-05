<?php
/**
 * Explicit client-address resolution for public verification quotas.
 * No automatic trust of forwarding headers; never loads or configures a proxy.
 * The caller must explicitly select a mode based on verified server topology.
 */
declare(strict_types=1);

final class ATN_Community_Client_Address {
    private static function packed($value): string {
        if (!is_string($value) || strlen($value) > 45 ||
            !filter_var($value, FILTER_VALIDATE_IP)) {
            throw new InvalidArgumentException('invalid_client_address');
        }
        $packed = inet_pton($value);
        if ($packed === false) { throw new InvalidArgumentException('invalid_client_address'); }
        if (strlen($packed) === 16 &&
            substr($packed, 0, 12) === str_repeat("\0", 10) . "\xff\xff") {
            return substr($packed, 12);
        }
        return $packed;
    }

    // Only when REMOTE_ADDR is known to be the actual client (including a
    // server-level trusted rewrite). Ignore all HTTP headers in this mode.
    public static function direct(array $server): string {
        return inet_ntop(self::packed($server['REMOTE_ADDR'] ?? null));
    }

    // Only for a confirmed last-hop proxy which overwrites the selected
    // single-address header. No chain parsing, no fallback to other headers.
    // Exact addresses deliberately restrict the trust boundary; operators must
    // supply the verified peer list, never a value from the request.
    public static function behindProxy(array $server, array $trustedPeers, string $header): string {
        if (!in_array($header, ['HTTP_CF_CONNECTING_IP','HTTP_X_REAL_IP'], true) ||
            count($trustedPeers) < 1 || count($trustedPeers) > 256) {
            throw new InvalidArgumentException('invalid_proxy_configuration');
        }
        $peer = self::packed($server['REMOTE_ADDR'] ?? null);
        $trusted = false;
        foreach ($trustedPeers as $address) {
            if (self::packed($address) === $peer) { $trusted = true; }
        }
        if (!$trusted) { throw new DomainException('untrusted_proxy'); }
        return inet_ntop(self::packed($server[$header] ?? null));
    }
}
