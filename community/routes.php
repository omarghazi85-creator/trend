<?php
/**
 * Explicit community REST composition for a future approved release.
 * No hooks, activation, settings, schema queries, mail or scheduled work.
 * The release process must verify schema readiness and approve deployment
 * before calling this adapter on rest_api_init. Public verification remains
 * opt-in until proxy topology and token-log/cache policy are confirmed.
 */
declare(strict_types=1);
require_once __DIR__ . '/owner-routes.php';
require_once __DIR__ . '/admin-routes.php';
require_once __DIR__ . '/public-route.php';

final class ATN_Community_Routes {
    private $db;
    private int $now;
    private bool $registered = false;

    public function __construct($wpdb, int $now) {
        if ($now < 1) { throw new InvalidArgumentException('invalid_clock'); }
        $this->db = $wpdb;
        $this->now = $now;
    }

    /**
     * $releaseApproved and $trustedClient must come from the eventual
     * server-side release controller, never from a REST or form parameter.
     * Per-request registration performs no schema or membership reads.
     */
    public function register(bool $releaseApproved, ?callable $trustedClient = null): void {
        if (!$releaseApproved || !doing_action('rest_api_init')) {
            throw new LogicException('community_routes_not_authorized');
        }
        if ($this->registered) {
            throw new LogicException('community_routes_already_registered');
        }
        // Construct all adapters before registering any endpoint so invalid
        // local configuration cannot leave a partially registered namespace.
        $wordpress = new ATN_Community_WordPress($this->db, $this->now);
        $owner = new ATN_Community_Owner_Routes($wordpress);
        $admin = new ATN_Community_Admin_Routes($this->db, $this->now);
        $public = $trustedClient === null ? null : new ATN_Community_Public_Route($wordpress, $trustedClient);
        $this->registered = true;
        $owner->register();
        $admin->register();
        if ($public !== null) { $public->register(); }
    }
}
