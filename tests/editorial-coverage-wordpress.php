<?php
/** Real WordPress core integration, disposable GitHub runner only. No live site. */
declare(strict_types=1);
if (getenv('GITHUB_ACTIONS') !== 'true' || PHP_SAPI !== 'cli' || $argc !== 2) {
    throw new RuntimeException('isolated_ci_only');
}
$root=realpath($argv[1]);
if (!$root || !str_starts_with($root,realpath(sys_get_temp_dir()).'/') ||
    !is_file($root.'/wp-config.php')) { throw new RuntimeException('invalid_fixture_root'); }
define('WP_INSTALLING',true);
require $root.'/wp-load.php';
require_once ABSPATH.'wp-admin/includes/upgrade.php';
function atn_ci_check(bool $value,string $message):void {
    if (!$value) { throw new RuntimeException($message); }
}
// Refuse all external HTTP calls and actual mail, including core install hooks.
add_filter('pre_http_request',static fn()=>new WP_Error('fixture_network_disabled'),PHP_INT_MAX);
add_filter('pre_wp_mail',static fn()=>true,PHP_INT_MAX);
atn_ci_check(DB_NAME==='atn_wp_ci' && DB_HOST==='localhost' && !is_blog_installed(),'fixture_database_only');
$installed=wp_install('ATN fixture','atn_fixture_admin','fixture@example.invalid',false,'',wp_generate_password(32));
wp_installing(false);
$admin=(int)$installed['user_id'];
update_option('permalink_structure','/archives/%post_id%/');
$GLOBALS['wp_rewrite']->init();
wp_set_current_user($admin);
require_once __DIR__.'/../atn-lightview.php';
require_once __DIR__.'/../editorial/coverage-resolver.php';
function atn_ci_login(int $id):void {
    $expiry=time()+3600;
    $token=WP_Session_Tokens::get_instance($id)->create($expiry);
    $_COOKIE[LOGGED_IN_COOKIE]=wp_generate_auth_cookie($id,$expiry,'logged_in',$token);
    wp_set_current_user($id);
    atn_ci_check(wp_get_session_token()===$token,'real_session_cookie');
}
function atn_ci_post(array $data):int {
    $id=wp_insert_post($data,true);
    if (is_wp_error($id) || !$id) { throw new RuntimeException('fixture_post_insert'); }
    return (int)$id;
}
atn_ci_login($admin);
$parent=atn_ci_post(['import_id'=>61269,'post_type'=>'page','post_status'=>'publish','post_title'=>'أرشيف الترند','post_name'=>'trend-archive']);
atn_ci_check($parent===61269,'archive_parent');
$archive=atn_ci_post(['post_type'=>'page','post_status'=>'publish','post_parent'=>$parent,
    'post_title'=>'حصيلة السودان','post_name'=>'sd-search-2026-12-06',
    'post_content'=>'<article class="atna-item"><h3>الأسواق</h3><p>بيانات اختبارية</p></article>']);
$article=atn_ci_post(['post_type'=>'post','post_status'=>'publish','post_title'=>'تقرير الأسواق','post_content'=>'نص اختباري']);
$page=get_permalink($archive);
$url=get_permalink($article);
atn_ci_check($page==='https://arabiatrend.com/trend-archive/sd-search-2026-12-06/' &&
    rtrim($url,'/')==='https://arabiatrend.com/archives/'.$article,'real_permalink_contract');
$key=substr(hash('sha256','الأسواق'),0,16);
$detail=$page.'?atn_item='.$key;

// Exercise the previously reproduced random-post conflict through the actual
// WP_Query and template_redirect dispatcher, not a stubbed archive resolver.
// Intercept the actual WP redirect before headers/exit; the late callback is
// a fixture for a theme's random-post action, not the live theme itself.
final class ATN_CI_Redirect extends RuntimeException {
    public string $destination;
    public int $status;
    public function __construct(string $destination,int $status) {
        parent::__construct('fixture_redirect');
        $this->destination=$destination;
        $this->status=$status;
    }
}
$originalQuery=$GLOBALS['wp_query'];
$originalMainQuery=$GLOBALS['wp_the_query'];
$originalGet=$_GET;
$originalMethod=$_SERVER['REQUEST_METHOD']??null;
$intercept=static function($location,$status) {
    throw new ATN_CI_Redirect($location,(int)$status);
};
$lateRandomCalls=0;
$lateRandom=static function()use(&$lateRandomCalls) {
    if (($_GET['random-post']??null)==='1') { ++$lateRandomCalls; }
};
add_filter('wp_redirect',$intercept,PHP_INT_MAX,2);
add_action('template_redirect',$lateRandom,10);
try {
    $archiveQuery=new WP_Query(['page_id'=>$archive]);
    $GLOBALS['wp_query']=$GLOBALS['wp_the_query']=$archiveQuery;
    atn_ci_check(is_singular('page') && get_queried_object_id()===$archive,'random_post_real_archive_query');
    $_GET=['atn_item'=>$key,'random-post'=>'1'];
    $_SERVER['REQUEST_METHOD']='GET';
    atn_ci_check(atn_lightview_focused_random_post_destination()===$detail,'random_post_real_resolver');
    atn_ci_check(has_action('template_redirect','atn_lightview_protect_focused_random_post')===-100,'random_post_early_hook');
    foreach (['GET','HEAD'] as $method) {
        $_SERVER['REQUEST_METHOD']=$method;
        try {
            do_action('template_redirect');
            throw new RuntimeException('random_post_redirect_missing');
        } catch(ATN_CI_Redirect $redirect) {
            atn_ci_check($redirect->destination===$detail && $redirect->status===302,'random_post_real_redirect');
        }
        atn_ci_check($lateRandomCalls===0,'random_post_late_handler_not_reached');
    }
    $_SERVER['REQUEST_METHOD']='GET';
    foreach ([['atn_item'=>$key],['random-post'=>'1'],
        ['atn_item'=>str_repeat('0',16),'random-post'=>'1'],
        ['atn_item'=>$key,'random-post'=>'1','preview'=>'true']] as $params) {
        $_GET=$params;
        atn_ci_check(atn_lightview_focused_random_post_destination()==='','random_post_nonconflict_untouched');
    }
    $_GET=['atn_item'=>$key,'random-post'=>'1'];
    $_SERVER['REQUEST_METHOD']='POST';
    atn_ci_check(atn_lightview_focused_random_post_destination()==='','random_post_nonread_untouched');
    $_SERVER['REQUEST_METHOD']='GET';
    $articleQuery=new WP_Query(['p'=>$article]);
    $GLOBALS['wp_query']=$GLOBALS['wp_the_query']=$articleQuery;
    atn_ci_check(is_singular('post') && get_queried_object_id()===$article,'random_post_real_article_query');
    atn_ci_check(atn_lightview_focused_random_post_destination()==='','random_post_ordinary_article_untouched');
} finally {
    remove_filter('wp_redirect',$intercept,PHP_INT_MAX);
    remove_action('template_redirect',$lateRandom,10);
    $GLOBALS['wp_query']=$originalQuery;
    $GLOBALS['wp_the_query']=$originalMainQuery;
    $_GET=$originalGet;
    if ($originalMethod===null) { unset($_SERVER['REQUEST_METHOD']); }
    else { $_SERVER['REQUEST_METHOD']=$originalMethod; }
}
$next=wp_json_encode(['version'=>1,'scope'=>'offline_reviewed_coverage_only','blocks'=>[[
    'detailUrl'=>$detail,'detailTitle'=>'الأسواق','country'=>'sd',
    'articles'=>[['url'=>$url,'title'=>'تقرير الأسواق']]
]]],JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);
$meta='_atn_reviewed_coverage_v1';
$private=dirname($root).'/atn-plan-'.bin2hex(random_bytes(8)).'.json';
$plan=['version'=>1,'scope'=>'offline_wordpress_coverage_preflight_only','updates'=>[[
    'pageUrl'=>$page,'metaKey'=>$meta,'expectedMetaValue'=>null,'metaValue'=>$next
]]];
atn_ci_check(file_put_contents($private,wp_json_encode($plan))!==false && chmod($private,0600),'private_plan');
try {
    $_SERVER['DOCUMENT_ROOT']=$root;
    $screen=atn_reviewed_coverage_development_screen($GLOBALS['wpdb'],$private);
    $q=['page'=>'atn-reviewed-coverage','archive'=>(string)$archive];
    $preview=static function()use($screen,$q):array{
        $_SERVER['REQUEST_METHOD']='GET';
        $r=$screen->handle('GET',$q,[]);
        atn_ci_check($r['status']===200 && str_contains($r['html'],'تقرير الأسواق'),'real_wp_preview');
        preg_match_all('/<input type="hidden" name="([^"]+)" value="([^"]*)">/',$r['html'],$fields,PREG_SET_ORDER);
        $form=[];
        foreach($fields as $f){$form[$f[1]]=html_entity_decode($f[2],ENT_QUOTES|ENT_HTML5,'UTF-8');}
        atn_ci_check(count($form)===7,'real_wp_form_fields');
        return $form+['confirm'=>'yes'];
    };
    $submit=static function(array $form)use($screen,$q):array{
        $_SERVER['REQUEST_METHOD']='POST';
        return $screen->handle('POST',$q,$form);
    };
    $form=$preview();
    atn_ci_check(get_post_meta($archive,$meta,false)===[],'preview_read_only');
    $bad=$form;$bad['nonce']='forged';
    atn_ci_check($submit($bad)['status']===403,'real_nonce_rejection');
    $missing=$form;unset($missing['confirm']);
    atn_ci_check($submit($missing)['status']===400,'explicit_approval');
    $reader=wp_insert_user(['user_login'=>'atn_fixture_reader','user_pass'=>wp_generate_password(24),'role'=>'subscriber']);
    atn_ci_check(is_int($reader),'reader_fixture');
    atn_ci_login($reader);
    atn_ci_check($submit($form)['status']===403,'real_role_rejection');
    atn_ci_login($admin);
    $form=$preview();
    wp_update_post(['ID'=>$article,'post_content'=>'محتوى محدث']);
    atn_ci_check($submit($form)['status']===409 && get_post_meta($archive,$meta,false)===[],'real_stale_review');
    $form=$preview();
    atn_ci_check($submit($form)['status']===200,'real_approved_write');
    // The read-only preview populated WP metadata cache before the write.
    atn_ci_check(get_post_meta($archive,$meta,false)===[$next],'real_wp_metadata_and_cache');
    atn_ci_check($submit($form)['status']===404 && get_post_meta($archive,$meta,false)===[$next],'real_replay');
    $html=atn_lightview_reviewed_coverage_html($next,$detail,'الأسواق','sd');
    atn_ci_check(str_contains($html,esc_url($url)) && str_contains($html,'تقرير الأسواق'),'real_public_link');
    wp_update_post(['ID'=>$article,'post_status'=>'draft']);
    atn_ci_check(atn_lightview_reviewed_coverage_html($next,$detail,'الأسواق','sd')==='','unpublished_hidden');
    echo "PASS: real WordPress session, roles, nonce, stale review, approval, metadata cache, replay and public link\n";
} finally { unlink($private); }

 // Exercise community adapters on the same disposable WordPress installation.
 // Explicit fixture DDL only; never install these tables on the live site.
require_once __DIR__.'/../community/wordpress.php';
require_once __DIR__.'/../community/admin.php';
require_once __DIR__.'/../community/schema-readiness.php';
$db=$GLOBALS['wpdb'];
$now=strtotime('2026-12-07T12:00:00+03:00');
$store=new ATN_Community_Store($db);
$quota=new ATN_Community_Quota($db,str_repeat('fixture-only-key-',3));
$manager=ATN_Community_Admin::wordpress($db,$now);
$readiness=new ATN_Community_Schema_Readiness($db);
atn_ci_check(!$readiness->inspect()['ready'],'community_missing_schema');
foreach([$store->schemaSql(),$quota->schemaSql(),$manager->schemaSql()] as $ddl){
    atn_ci_check($db->query($ddl)!==false,'community_fixture_ddl');
}
atn_ci_check($readiness->inspect()['ready'],'community_real_schema');
// Only in this disposable database: simulate a legacy FK that would allow
// user deletion to cascade to the permanent membership record.
$memberTable=$db->prefix.'atn_community_members';
atn_ci_check($db->query("ALTER TABLE {$memberTable} ADD CONSTRAINT atn_ci_member_owner_fk FOREIGN KEY (user_id) REFERENCES {$db->users} (ID) ON DELETE CASCADE")!==false,'community_fixture_legacy_fk');
$foreignKeyReadiness=$readiness->inspect();
atn_ci_check(!$foreignKeyReadiness['ready'] && in_array('unexpected_foreign_key',$foreignKeyReadiness['issues']['members'],true),'community_legacy_fk_blocks_release');
atn_ci_check($db->query("ALTER TABLE {$memberTable} DROP FOREIGN KEY atn_ci_member_owner_fk")!==false,'community_fixture_drop_legacy_fk');
atn_ci_check($readiness->inspect()['ready'],'community_schema_after_fk_removal');
// An inherited country restriction would reject valid readers from other
// countries even though the column and indexes meet the schema contract.
atn_ci_check($db->query("ALTER TABLE {$memberTable} ADD CONSTRAINT atn_ci_legacy_country CHECK (country = 'SA')")!==false,'community_fixture_legacy_check');
$checkReadiness=$readiness->inspect();
atn_ci_check(!$checkReadiness['ready'] && in_array('unexpected_check_constraint',$checkReadiness['issues']['members'],true),'community_legacy_check_blocks_release');
atn_ci_check($db->query("ALTER TABLE {$memberTable} DROP CHECK atn_ci_legacy_country")!==false,'community_fixture_drop_legacy_check');
atn_ci_check($readiness->inspect()['ready'],'community_schema_after_check_removal');
// Only in the disposable database: a legacy trigger silently changes the
// country chosen by a reader. No member rows are inserted while it exists.
atn_ci_check($db->query("CREATE TRIGGER atn_ci_legacy_country_trigger BEFORE INSERT ON {$memberTable} FOR EACH ROW SET NEW.country = 'SA'")!==false,'community_fixture_legacy_trigger');
$triggerReadiness=$readiness->inspect();
atn_ci_check(!$triggerReadiness['ready'] && in_array('unexpected_trigger',$triggerReadiness['issues']['members'],true),'community_legacy_trigger_blocks_release');
atn_ci_check($db->query("DROP TRIGGER atn_ci_legacy_country_trigger")!==false,'community_fixture_drop_legacy_trigger');
atn_ci_check($readiness->inspect()['ready'],'community_schema_after_trigger_removal');
echo "PASS: real WordPress schema rejects inherited trigger without changing membership rows\n";
$captured=[];
add_filter('pre_wp_mail',static function($previous,$args)use(&$captured){
    $captured[]=$args;
    return true;
},PHP_INT_MAX,2);
function atn_ci_expect_domain(callable $operation,string $expected):void {
    try { $operation(); } catch(DomainException $e) {
        atn_ci_check($e->getMessage()===$expected,'community_unexpected_domain_error');
        return;
    }
    throw new RuntimeException('community_expected_rejection');
}
$memberId=wp_insert_user(['user_login'=>'atn_ci_member','user_email'=>'member@example.invalid',
    'user_pass'=>wp_generate_password(24),'role'=>'subscriber']);
atn_ci_check(is_int($memberId),'community_fixture_user');
atn_ci_login($memberId);
$requests=(new ATN_Community_WordPress($db,$now))->requests();
atn_ci_check($requests->view()===null,'community_initial_empty');
$requests->requestProof('POST',wp_create_nonce('atn_community_enrollment_request'),'KM');
atn_ci_check(count($captured)===1 && $captured[0]['to']==='member@example.invalid','community_mail_intercept');
atn_ci_check($store->findForOwner($memberId)===null,'community_no_issue_before_proof');
$proof=explode("\n\n",$captured[0]['message'])[1];
$nonce=wp_create_nonce('atn_community_enrollment_confirm');
$member=$requests->confirm('POST',$nonce,'KM',$proof);
atn_ci_check($member['level']==='reader' && $member['country']==='KM' &&
    $member['joined_on']==='2026-12-07' && $member['expires_on']==='2027-12-07' &&
    !current_user_can('edit_posts'),'community_reader_membership');
atn_ci_check($requests->confirm('POST',$nonce,'KM',$proof)===$member,'community_issue_idempotent');
atn_ci_expect_domain(fn()=>$manager->decide('POST',wp_create_nonce('atn_community_admin_decision'),
    $member['number'],1,'level','contributor'),'administrator_required');
atn_ci_login($admin);
$decisionNonce=wp_create_nonce('atn_community_admin_decision');
$changed=$manager->decide('POST',$decisionNonce,$member['number'],1,'level','contributor');
atn_ci_check($changed['revision']===2 && $changed['level']==='contributor','community_admin_upgrade');
$manager->decide('POST',$decisionNonce,$member['number'],2,'suspend');
$public=(new ATN_Community_WordPress($db,$now))->verification('192.0.2.7');
atn_ci_check($public->verify('GET',$member['verification_token'])['body']===
    ['level'=>'contributor','status'=>'suspended','expires_on'=>'2027-12-07'],'community_public_private_projection');
atn_ci_login($memberId);
$late=strtotime('2027-11-25T12:00:00+03:00');
$renew=(new ATN_Community_WordPress($db,$late))->requests();
atn_ci_expect_domain(fn()=>$renew->renew('POST',wp_create_nonce('atn_community_membership_renew'),3),'renewal_not_available');
atn_ci_login($admin);
$manager->decide('POST',wp_create_nonce('atn_community_admin_decision'),$member['number'],3,'reactivate');
atn_ci_login($memberId);
$renewNonce=wp_create_nonce('atn_community_membership_renew');
$renewed=$renew->renew('POST',$renewNonce,4);
atn_ci_check($renewed['number']===$member['number'] && $renewed['joined_on']===$member['joined_on'] &&
    $renewed['verification_token']===$member['verification_token'] && $renewed['level']==='contributor' &&
    $renewed['expires_on']==='2028-12-07' && $renewed['revision']===5 &&
    !current_user_can('edit_posts'),'community_renew_preserves_identity');
atn_ci_expect_domain(fn()=>$renew->renew('POST',$renewNonce,4),'stale_revision');
atn_ci_check((int)$db->get_var("SELECT COUNT(*) FROM {$db->prefix}atn_community_audit")===3,'community_real_audit');
atn_ci_check(count($captured)===1,'community_no_additional_mail');
echo "PASS: real WordPress community schema, intercepted proof, issuance, admin decisions, private verification, renewal and audit\n";

// Exercise the registered REST routes through the actual WP_REST_Server
// dispatcher. This is not an HTTP/proxy test; no production routes are enabled.
require_once __DIR__.'/../community/routes.php';
$routes=new ATN_Community_Routes($db,$late);
add_action('rest_api_init',static function()use($routes){
    $routes->register(true,static fn(array $server):string=>'192.0.2.19');
});
$GLOBALS['wp_rest_server']=null;
rest_get_server();
function atn_ci_rest(string $method,string $path,?array $body=null,array $query=[],?string $nonce=null): WP_REST_Response {
    $_SERVER['REQUEST_METHOD']=$method;
    $r=new WP_REST_Request($method,'/atn-community/v1'.$path);
    $r->set_query_params($query);
    if ($nonce!==null) { $r->set_header('X-WP-Nonce',$nonce); }
    if ($body!==null) {
        $r->set_header('Content-Type','application/json');
        $r->set_body(wp_json_encode($body));
    }
    return rest_do_request($r);
}
function atn_ci_private_response(WP_REST_Response $r):void {
    $h=array_change_key_case($r->get_headers(),CASE_LOWER);
    atn_ci_check(str_contains($h['cache-control']??'','no-store') &&
        str_contains($h['x-robots-tag']??'','noindex') &&
        ($h['referrer-policy']??'')==='no-referrer','community_rest_privacy_headers');
}
$restNonce=wp_create_nonce('wp_rest');
$view=atn_ci_rest('GET','/membership',null,[],$restNonce);
atn_ci_check($view->get_status()===200 && $view->get_data()['member']===$renewed,'community_rest_owner_view');
atn_ci_private_response($view);
// A programmatic REST GET has null body; an HTTP GET may have an empty string.
// Both must work, but even a small supplied JSON body must fail closed.
$emptyRead=new WP_REST_Request('GET','/atn-community/v1/membership');
$emptyRead->set_header('X-WP-Nonce',$restNonce);
$emptyRead->set_body('');
atn_ci_check(rest_do_request($emptyRead)->get_status()===200,'community_rest_explicit_empty_body');
atn_ci_check(atn_ci_rest('GET','/membership',['unexpected'=>true],[],$restNonce)->get_status()===400,
    'community_rest_owner_get_body_rejected');
atn_ci_check(atn_ci_rest('GET','/membership')->get_status()===403,'community_rest_missing_nonce');
atn_ci_check(atn_ci_rest('GET','/admin/members',null,[],$restNonce)->get_status()===403,
    'community_rest_member_not_admin');
$bad=atn_ci_rest('POST','/membership-renew',['nonce'=>'forged','revision'=>5],[],$restNonce);
atn_ci_check($bad->get_status()===403 && $store->findForOwner($memberId)['revision']===5,
    'community_rest_action_csrf_no_write');

$other=wp_insert_user(['user_login'=>'atn_ci_other','user_email'=>'other@example.invalid',
    'user_pass'=>wp_generate_password(24),'role'=>'subscriber']);
atn_ci_check(is_int($other),'community_rest_other_fixture');
atn_ci_login($other);
$otherNonce=wp_create_nonce('wp_rest');
$otherView=atn_ci_rest('GET','/membership',null,[],$otherNonce);
atn_ci_check($otherView->get_status()===200 && $otherView->get_data()['member']===null,
    'community_rest_owner_isolation');
$nonces=$otherView->get_data()['nonces'];
$enroll=atn_ci_rest('POST','/enrollment-request',
    ['nonce'=>$nonces['enrollment_request'],'country'=>'DJ'],[],$otherNonce);
atn_ci_check($enroll->get_status()===200 && $enroll->get_data()===['status'=>'verification_requested'] &&
    count($captured)===2 && $captured[1]['to']==='other@example.invalid' &&
    $store->findForOwner($other)===null,'community_rest_proof_only_by_intercepted_email');
$otherProof=explode("\n\n",$captured[1]['message'])[1];
// Exercise proof binding at the real REST + database boundary, before allocation.
foreach ([['country'=>'DJ','proof'=>$proof], ['country'=>'SO','proof'=>$otherProof]] as $wrong) {
    $invalid=atn_ci_rest('POST','/enrollment-confirm',
        ['nonce'=>$nonces['enrollment_confirm']]+$wrong,[],$otherNonce);
    atn_ci_check($invalid->get_status()===400 &&
        $invalid->get_data()===['error'=>'invalid_email_proof'] &&
        $store->findForOwner($other)===null,'community_rest_proof_binding_no_allocation');
}
$issued=atn_ci_rest('POST','/enrollment-confirm',
    ['nonce'=>$nonces['enrollment_confirm'],'country'=>'DJ','proof'=>$otherProof],[],$otherNonce);
atn_ci_check($issued->get_status()===200 && $issued->get_data()['level']==='reader' &&
    $issued->get_data()['country']==='DJ' && $issued->get_data()['number']!==$renewed['number'] &&
    !current_user_can('edit_posts'),'community_rest_issue_reader');
atn_ci_private_response($issued);
$originalOther=$store->findForOwner($other);
$replay=atn_ci_rest('POST','/enrollment-confirm',
    ['nonce'=>$nonces['enrollment_confirm'],'country'=>'DJ','proof'=>$otherProof],[],$otherNonce);
atn_ci_check($replay->get_status()===200 && $replay->get_data()===$issued->get_data() &&
    $store->findForOwner($other)===$originalOther,'community_rest_idempotent_proof_replay');
// The original proof request consumed one of three slots. Requests for an
// existing member still consume quota but must never send another message.
for ($i=0;$i<2;$i++) {
    $already=atn_ci_rest('POST','/enrollment-request',
        ['nonce'=>$nonces['enrollment_request'],'country'=>'DJ'],[],$otherNonce);
    atn_ci_check($already->get_status()===200 &&
        $already->get_data()===['status'=>'already_member'],'community_rest_existing_member_no_mail');
}
$limited=atn_ci_rest('POST','/enrollment-request',
    ['nonce'=>$nonces['enrollment_request'],'country'=>'DJ'],[],$otherNonce);
atn_ci_check($limited->get_status()===429 && $limited->get_data()===['error'=>'rate_limited'] &&
    $store->findForOwner($other)===$originalOther && count($captured)===2,
    'community_rest_persistent_quota_no_mutation_or_mail');
atn_ci_private_response($limited);
echo "PASS: real REST proof binding, replay idempotence and persistent enrollment quota\n";


atn_ci_login($admin);
$adminNonce=wp_create_nonce('wp_rest');
$list=atn_ci_rest('GET','/admin/members',null,['limit'=>'1'],$adminNonce);
atn_ci_check($list->get_status()===200 && count($list->get_data()['items'])===1 &&
    $list->get_data()['next']===$renewed['number'] &&
    !array_key_exists('verification_token',$list->get_data()['items'][0]),'community_rest_admin_page');
atn_ci_private_response($list);
atn_ci_check(atn_ci_rest('GET','/admin/members',['unexpected'=>true],[],$adminNonce)->get_status()===400,
    'community_rest_admin_get_body_rejected');
$decision=['nonce'=>$list->get_data()['decision_nonce'],'number'=>$renewed['number'],
    'revision'=>5,'action'=>'suspend'];
$approved=atn_ci_rest('POST','/admin/decision',$decision,[],$adminNonce);
atn_ci_check($approved->get_status()===200 && $approved->get_data()['revision']===6 &&
    $approved->get_data()['suspended']===true,'community_rest_admin_decision');
atn_ci_check(atn_ci_rest('POST','/admin/decision',$decision,[],$adminNonce)->get_status()===409,
    'community_rest_admin_stale');
$history=atn_ci_rest('GET','/admin/members/'.$renewed['number'].'/history',null,[],$adminNonce);
atn_ci_check($history->get_status()===200 && count($history->get_data()['items'])===4,
    'community_rest_admin_audit');

unset($_COOKIE[LOGGED_IN_COOKIE]);
wp_set_current_user(0);
atn_ci_check(atn_ci_rest('GET','/membership',null,[],$restNonce)->get_status()===401,
    'community_rest_anonymous_denied');
$verified=atn_ci_rest('POST','/verify',['token'=>$renewed['verification_token']]);
atn_ci_check($verified->get_status()===200 && $verified->get_data()===
    ['level'=>'contributor','status'=>'suspended','expires_on'=>'2028-12-07'],
    'community_rest_public_allowlist');
atn_ci_private_response($verified);
$rejected=atn_ci_rest('POST','/verify',['token'=>$renewed['verification_token']],['token'=>'invalid']);
atn_ci_check($rejected->get_status()===400,'community_rest_public_query_rejected');
atn_ci_private_response($rejected);
atn_ci_check(count($captured)===2,'community_rest_no_extra_mail');
echo "PASS: registered community REST dispatch, owner isolation, dual CSRF, enrollment, admin paging/decision/audit and public privacy\n";

// Force a real duplicate-key audit failure after the membership update.
// The transaction must roll back both the revision and suspension change.
atn_ci_login($admin);
$before=$store->findForOwner($memberId);
atn_ci_check($before['revision']===6 && $before['suspended']===true,'community_rollback_baseline');
$auditTable=$db->prefix.'atn_community_audit';
$numericId=ltrim(substr($before['number'],3),'0');
atn_ci_check($db->insert($auditTable,[
    'member_id'=>$numericId,'actor_user_id'=>$admin,'old_level'=>$before['level'],'new_level'=>$before['level'],
    'old_suspended'=>1,'new_suspended'=>0,'revision'=>7,'changed_at'=>gmdate('Y-m-d H:i:s',$late),
],['%s','%d','%s','%s','%d','%d','%d','%s'])===1,'community_fixture_audit_collision');
$beforeAudit=(int)$db->get_var("SELECT COUNT(*) FROM {$auditTable}");
$retryDecision=['nonce'=>wp_create_nonce('atn_community_admin_decision'),'number'=>$before['number'],
    'revision'=>6,'action'=>'reactivate'];
$restAdminNonce=wp_create_nonce('wp_rest');
$previousSuppression=$db->suppress_errors(true);
try {
    $failed=atn_ci_rest('POST','/admin/decision',$retryDecision,[],$restAdminNonce);
} finally { $db->suppress_errors($previousSuppression); }
atn_ci_check($failed->get_status()===503 && $failed->get_data()===['error'=>'community_unavailable'],
    'community_audit_failure_private');
atn_ci_private_response($failed);
atn_ci_check($store->findForOwner($memberId)===$before &&
    (int)$db->get_var("SELECT COUNT(*) FROM {$auditTable}")===$beforeAudit,'community_real_audit_rollback');
// Remove only the deliberately inserted collision row on the disposable fixture.
atn_ci_check($db->delete($auditTable,['member_id'=>$numericId,'revision'=>7],['%s','%d'])===1,
    'community_fixture_collision_removed');
$retried=atn_ci_rest('POST','/admin/decision',$retryDecision,[],$restAdminNonce);
atn_ci_check($retried->get_status()===200 && $retried->get_data()['revision']===7 &&
    $retried->get_data()['suspended']===false,'community_rollback_retry');
$after=$store->findForOwner($memberId);
$expected=$before;$expected['revision']=7;$expected['suspended']=false;
atn_ci_check($after===$expected && (int)$db->get_var("SELECT COUNT(*) FROM {$auditTable}")===$beforeAudit,
    'community_atomic_retry_preserves_identity');
echo "PASS: real REST audit collision rolls back membership and permits a clean retry\n";

// Exercise public quota exhaustion through the real REST dispatcher and InnoDB.
// Seed only the disposable fixture counter near its limit; no load test.
unset($_COOKIE[LOGGED_IN_COOKIE]);
wp_set_current_user(0);
$quotaTable=$db->prefix.'atn_community_quota';
$window=intdiv($late,60)*60;
$quotaRows=$db->get_results($db->prepare("SELECT bucket,hits FROM {$quotaTable} WHERE action = %s AND window_start = %d",'public_verify',$window),'ARRAY_A');
atn_ci_check(is_array($quotaRows) && count($quotaRows)===1 && (int)$quotaRows[0]['hits']===1,'community_public_quota_fixture');
$bucket=(int)$quotaRows[0]['bucket'];
atn_ci_check($db->update($quotaTable,['hits'=>59],['action'=>'public_verify','bucket'=>$bucket],['%d'],['%s','%d'])===1,'community_public_quota_near_limit');
$readHits=static fn():int=>(int)$db->get_var($db->prepare("SELECT hits FROM {$quotaTable} WHERE action = %s AND bucket = %d",'public_verify',$bucket));
$malformed=atn_ci_rest('POST','/verify',['token'=>'not-a-token']);
atn_ci_check($malformed->get_status()===404,'community_public_bad_token');
atn_ci_private_response($malformed);
$duplicate=new WP_REST_Request('POST','/atn-community/v1/verify');
$duplicate->set_header('Content-Type','application/json');
$duplicate->set_body('{"token":"'.str_repeat('a',64).'","token":"'.$after['verification_token'].'"}');
$ambiguous=rest_do_request($duplicate);
atn_ci_check($ambiguous->get_status()===400 && $readHits()===59,'community_public_malformed_does_not_consume');
atn_ci_private_response($ambiguous);
$missingToken=hash('sha256','atn-ci-missing-card');
$missing=atn_ci_rest('POST','/verify',['token'=>$missingToken]);
atn_ci_check($missing->get_status()===404 && $missing->get_data()===['error'=>'membership_not_found'] && $readHits()===60,'community_public_unknown_consumes_last_slot');
atn_ci_private_response($missing);
$limited=atn_ci_rest('POST','/verify',['token'=>$after['verification_token']]);
atn_ci_check($limited->get_status()===429 && $limited->get_data()===['error'=>'rate_limited'] && $readHits()===60,'community_public_token_rotation_cannot_bypass_quota');
atn_ci_private_response($limited);
$nextWindow=(new ATN_Community_WordPress($db,$late+60))->verification('192.0.2.19')->verify('GET',$after['verification_token']);
atn_ci_check($nextWindow['status']===200 && $nextWindow['body']===['level'=>'contributor','status'=>'active','expires_on'=>'2028-12-07'] && $readHits()===1,'community_public_next_window_recovers');
atn_ci_check($store->findForOwner($memberId)===$after && $store->findForOwner($other)===$originalOther && count($captured)===2,'community_public_quota_no_member_mutation_or_mail');
echo "PASS: real public REST quota, malformed JSON, token rotation, next-window recovery and no membership mutation\n";

// Independently connected WordPress requests must share the same persistent
// quota, including mapped IPv4 and a request delayed across a window boundary.
$quotaPeerDb=new wpdb(DB_USER,DB_PASSWORD,DB_NAME,DB_HOST);
$quotaPeerDb->set_prefix($db->prefix);
try {
    $delayed=(new ATN_Community_WordPress($quotaPeerDb,$late))->verification('192.0.2.19')->verify('GET',$after['verification_token']);
    atn_ci_check($delayed['status']===429 && $delayed['body']===['error'=>'rate_limited'] &&
        $readHits()===1,'community_real_delayed_quota_cannot_reset_newer_window');
    $mapped=(new ATN_Community_WordPress($quotaPeerDb,$late+60))->verification('::ffff:192.0.2.19')->verify('GET',$after['verification_token']);
    atn_ci_check($mapped['status']===200 && $mapped['body']===$nextWindow['body'] &&
        $readHits()===2,'community_real_mapped_ip_shares_persistent_quota');
    $peerWindow=(new ATN_Community_WordPress($db,$late+60))->verification('192.0.2.19')->verify('GET',$missingToken);
    atn_ci_check($peerWindow['status']===404 && $readHits()===3,'community_real_independent_connection_counter_visible');
    atn_ci_check($store->findForOwner($memberId)===$after &&
        $store->findForOwner($other)===$originalOther && count($captured)===2,
        'community_real_independent_quota_no_member_mutation_or_mail');
} finally {
    $quotaPeerDb->close();
}
echo "PASS: real quota shared across independent WP connections, mapped IP normalization, stale-window denial and no member mutation\n";


// Seed an expired membership only in the disposable database. Enrollment
// proof has already been tested above; this fixture isolates REST renewal.
$expiredOwner=wp_insert_user(['user_login'=>'atn_ci_expired','user_email'=>'expired@example.invalid',
    'user_pass'=>wp_generate_password(24),'role'=>'subscriber']);
atn_ci_check(is_int($expiredOwner),'community_expired_owner_fixture');
$expiredBefore=$store->issueForVerifiedOwner($expiredOwner,'SO','2025-12-07');
atn_ci_check($expiredBefore['expires_on']==='2026-12-07','community_expired_date_fixture');
atn_ci_login($expiredOwner);
$expiredRestNonce=wp_create_nonce('wp_rest');
$expiredView=atn_ci_rest('GET','/membership',null,[],$expiredRestNonce);
atn_ci_check($expiredView->get_status()===200 && $expiredView->get_data()['member']['status']==='expired' &&
    $expiredView->get_data()['member']['can_renew']===true,'community_rest_expired_can_renew');
$expiredPayload=['nonce'=>$expiredView->get_data()['nonces']['membership_renew'],'revision'=>$expiredBefore['revision']];
$expiredRenewed=atn_ci_rest('POST','/membership-renew',$expiredPayload,[],$expiredRestNonce);
$expiredExpected=$expiredBefore;
$expiredExpected['expires_on']='2028-11-25';
$expiredExpected['revision']=2;
atn_ci_check($expiredRenewed->get_status()===200 && $expiredRenewed->get_data()['status']==='active' &&
    $expiredRenewed->get_data()['can_renew']===false && $store->findForOwner($expiredOwner)===$expiredExpected,
    'community_rest_expired_renew_from_current_day');
atn_ci_private_response($expiredRenewed);
// Even refreshing the dashboard and using the new revision cannot stack years.
$refreshed=atn_ci_rest('GET','/membership',null,[],$expiredRestNonce);
atn_ci_check($refreshed->get_status()===200 && $refreshed->get_data()['member']===$expiredRenewed->get_data(),
    'community_rest_renewed_view_consistent');
$stacked=atn_ci_rest('POST','/membership-renew',['nonce'=>$refreshed->get_data()['nonces']['membership_renew'],
    'revision'=>2],[],$expiredRestNonce);
atn_ci_check($stacked->get_status()===409 && $stacked->get_data()===['error'=>'renewal_not_available'] &&
    $store->findForOwner($expiredOwner)===$expiredExpected && $store->findForOwner($memberId)===$after &&
    $store->findForOwner($other)===$originalOther && count($captured)===2 && !current_user_can('edit_posts'),
    'community_rest_renewal_no_stacking_or_cross_owner_mutation');
atn_ci_private_response($stacked);
echo "PASS: real REST expired membership renewal from current date, fresh-revision stacking rejected, identity and other owners preserved\n";

// Exact permanent numbers can be larger than JavaScript's safe integer range.
// Exercise adjacent IDs in the real disposable MySQL database, including the
// administrator's lock, update, audit association and keyset cursor.
require_once __DIR__.'/../community/admin-read.php';
atn_ci_login($admin);
$largeIds=['9007199254740992','9007199254740993','9007199254740994'];
foreach($largeIds as $i=>$largeId){
    atn_ci_check($db->insert($db->prefix.'atn_community_members',[
        'id'=>$largeId,'user_id'=>9900001+$i,'country'=>'DJ','level'=>'reader',
        'joined_on'=>'2026-12-05','expires_on'=>'2027-12-05','suspended'=>0,
        'verification_token'=>hash('sha256','fixture-large-id-'.$largeId),'revision'=>1
    ],['%d','%d','%s','%s','%s','%s','%d','%s','%d'])===1,'community_large_id_fixture');
}
$largeReader=ATN_Community_Admin_Read::wordpress($db,$late);
foreach($largeIds as $largeId){
    atn_ci_check($largeReader->find('AT-'.$largeId)['number']==='AT-'.$largeId,'community_large_exact_lookup');
}
$largePage=$largeReader->members('AT-'.$largeIds[0],2);
atn_ci_check(array_column($largePage['items'],'number')===['AT-'.$largeIds[1],'AT-'.$largeIds[2]],
    'community_large_exact_keyset');
$largeManager=ATN_Community_Admin::wordpress($db,$late);
$largeDecision=$largeManager->decide('POST',wp_create_nonce('atn_community_admin_decision'),'AT-'.$largeIds[1],1,'suspend');
atn_ci_check($largeDecision['number']==='AT-'.$largeIds[1] && $largeDecision['revision']===2,'community_large_exact_decision');
foreach($largeIds as $i=>$largeId){
    $largeMember=$largeReader->find('AT-'.$largeId);
    $largeHistory=$largeReader->history('AT-'.$largeId);
    atn_ci_check($largeMember['suspended']===($i===1) && $largeMember['revision']===($i===1?2:1) &&
        count($largeHistory['items'])===($i===1?1:0),'community_large_neighbor_isolation');
}
echo "PASS: real BIGINT membership lookup, keyset pagination, decision and audit isolate adjacent IDs\n";
