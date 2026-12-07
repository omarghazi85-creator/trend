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
