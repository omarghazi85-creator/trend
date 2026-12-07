<?php
/** Disposable GitHub-hosted runner only. Synthetic WordPress-shaped tables,
 * real InnoDB transactions and two independent PDO connections. No WordPress
 * connection, credentials, or production writes. */
declare(strict_types=1);
if (getenv('GITHUB_ACTIONS') !== 'true') {
    throw new RuntimeException('Only run on the isolated CI fixture');
}
require __DIR__ . '/../editorial/coverage-write.php';

function check(bool $ok, string $reason): void {
    if (!$ok) { throw new RuntimeException($reason); }
}
function connectFixture(): PDO {
    return new PDO('mysql:host=localhost;dbname=atn_coverage_ci;charset=utf8mb4',
        'atn_coverage_ci','atn_fixture_only',[
            PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_EMULATE_PREPARES=>false,
        ]);
}
final class FixtureDb {
    public string $posts='wp_posts', $postmeta='wp_postmeta', $last_error='';
    public $beforeStart=null, $beforeWrite=null, $afterWrite=null;
    public function __construct(public PDO $pdo) {}
    public function prepare(string $sql, ...$args): string {
        $i=0;
        $prepared=preg_replace_callback('/%[ds]/',function($m) use (&$i,$args) {
            $value=$args[$i++];
            return $m[0]==='%d' ? (string)(int)$value : $this->pdo->quote((string)$value);
        },$sql);
        check($i===count($args),'fixture_placeholder_count');
        return $prepared;
    }
    public function get_results(string $sql, string $mode): array {
        return $this->pdo->query($sql)->fetchAll(PDO::FETCH_ASSOC);
    }
    public function query(string $sql): int {
        if ($sql==='START TRANSACTION' && $this->beforeStart) {
            $hook=$this->beforeStart; $this->beforeStart=null; $hook();
        }
        if (preg_match('/^(INSERT|UPDATE) /',$sql) && $this->beforeWrite) {
            $hook=$this->beforeWrite; $this->beforeWrite=null; $hook();
        }
        $changed=$this->pdo->exec($sql);
        if (preg_match('/^(INSERT|UPDATE) /',$sql) && $this->afterWrite) {
            $hook=$this->afterWrite; $this->afterWrite=null; $hook();
        }
        return $changed;
    }
}
class WP_Post {
    public function __construct(public int $ID,public string $post_name,
        public string $post_type,public string $post_status,public string $post_password,
        public string $post_content,public string $post_title) {}
}
function is_user_logged_in(){return true;}
function wp_get_session_token(){return 'fixture-session';}
function current_user_can($cap,...$args){return true;}
function wp_verify_nonce($n,$action){return $n===$action?1:false;}
function get_post($id){
    global $pdo;
    $q=$pdo->prepare('SELECT ID,post_name,post_type,post_status,post_password,post_content,post_title FROM wp_posts WHERE ID=?');
    $q->execute([$id]); $r=$q->fetch(PDO::FETCH_NUM);
    return $r ? new WP_Post((int)$r[0],...array_slice($r,1)) : null;
}
function get_permalink($p){return $p->ID===10?'https://arabiatrend.com/trend-archive/sd-search-2026-12-06/':'https://arabiatrend.com/archives/'.$p->ID;}
function atn_lightview_archive_focus_post($p){return $p instanceof WP_Post && $p->ID===10;}
function atn_lightview_archive_title_allowed($s){return trim($s)!=='';}
function atn_lightview_archive_focus_cards($s){return [str_repeat('a',16)=>['name'=>'الأسواق']];}
function wp_cache_delete($id,$group){global $cache;$cache[]=[$id,$group];}

$pdo=connectFixture();
$other=connectFixture();
$other->exec('SET SESSION innodb_lock_wait_timeout=1');
$pdo->exec("CREATE TABLE wp_posts (ID bigint unsigned NOT NULL PRIMARY KEY,
 post_name varchar(200) NOT NULL, post_type varchar(20) NOT NULL,
 post_status varchar(20) NOT NULL, post_password varchar(255) NOT NULL,
 post_parent bigint unsigned NOT NULL, post_content longtext NOT NULL,
 post_title text NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
$pdo->exec("CREATE TABLE wp_postmeta (meta_id bigint unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,
 post_id bigint unsigned NOT NULL, meta_key varchar(255), meta_value longtext,
 KEY post_id (post_id), KEY meta_key (meta_key(191))) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
$insert=$pdo->prepare('INSERT INTO wp_posts VALUES (?,?,?,?,?,?,?,?)');
$insert->execute([10,'sd-search-2026-12-06','page','publish','',61269,'saved','الأرشيف']);
$insert->execute([123,'article-one','post','publish','',0,'نص أول','تقرير أول']);
$insert->execute([124,'article-two','post','publish','',0,'نص ثان','تقرير ثان']);
$page='https://arabiatrend.com/trend-archive/sd-search-2026-12-06/';
$block=['detailUrl'=>$page.'?atn_item='.str_repeat('a',16),'detailTitle'=>'الأسواق','country'=>'sd',
 'articles'=>[['url'=>'https://arabiatrend.com/archives/123','title'=>'تقرير أول']]];
$snapshot=static fn($b)=>json_encode(['version'=>1,'scope'=>'offline_reviewed_coverage_only','blocks'=>[$b]],JSON_THROW_ON_ERROR|JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);
$old=$snapshot($block);
$block['articles'][]=['url'=>'https://arabiatrend.com/archives/124','title'=>'تقرير ثان'];
$next=$snapshot($block);
$db=new FixtureDb($pdo);
$writer=new ATN_Reviewed_Coverage_Write($db);
$cache=[];
$save=static fn($expected,$value)=>$writer->save('POST',10,$page,$expected,$value,ATN_Reviewed_Coverage_Write::nonceAction(10,$expected,$value));
$read=static fn()=> $other->query("SELECT meta_value FROM wp_postmeta WHERE post_id=10 AND meta_key='_atn_reviewed_coverage_v1'")->fetchAll(PDO::FETCH_COLUMN);
$reject=static function($expected,$value,$reason) use ($save) {
    try { $save($expected,$value); }
    catch (DomainException $e) { check($e->getMessage()===$reason,'unexpected_rejection'); return; }
    throw new RuntimeException('expected_rejection_missing');
};
check($save(null,$old)==='saved','insert_failed');
check($read()===[$old],'insert_not_committed');
check($cache===[[10,'post_meta']],'insert_cache');
echo "PASS: initial insert committed and cache invalidated\n";

$db->beforeStart=static function() use ($other) {
    $other->exec("UPDATE wp_posts SET post_content='edited' WHERE ID=124");
};
$reject($old,$next,'stale_article');
check($read()===[$old] && count($cache)===1,'stale_article_wrote');
check(!$pdo->inTransaction(),'rollback_missing');
$other->exec("UPDATE wp_posts SET post_content='نص ثان' WHERE ID=124");
echo "PASS: concurrent edit before transaction rejected and rolled back\n";

$db->beforeWrite=static function() use ($other) {
    // A distinct autocommit connection must not alter either locked row.
    foreach ([10,124] as $id) {
        $blocked=false;
        try { $other->exec("UPDATE wp_posts SET post_content='unexpected' WHERE ID=".$id); }
        catch (PDOException $e) { $blocked=(int)($e->errorInfo[1]??0)===1205; }
        check($blocked,'row_not_locked_'.$id);
    }
};
check($save($old,$next)==='saved','append_failed');
check($read()===[$next] && count($cache)===2,'append_not_committed');
check(!$pdo->inTransaction(),'commit_missing');
$reject($old,$next,'stale_metadata');
check($read()===[$next] && count($cache)===2,'stale_metadata_wrote');
check($save($next,$next)==='unchanged','idempotent_retry_failed');
check($read()===[$next] && count($cache)===2,'retry_wrote');
echo "PASS: two real row locks, append commit, stale baseline and idempotent retry\n";

/* Failure after an actual SQL update must roll back, not just reject before
 * writing. The independent reader also proves uncommitted data is invisible. */
$insert->execute([125,'article-three','post','publish','',0,'نص ثالث','تقرير ثالث']);
$block['articles'][]=['url'=>'https://arabiatrend.com/archives/125','title'=>'تقرير ثالث'];
$third=$snapshot($block);
$db->afterWrite=static function() use ($pdo,$read,$next,$third) {
    $inside=$pdo->query("SELECT meta_value FROM wp_postmeta WHERE post_id=10 AND meta_key='_atn_reviewed_coverage_v1'")->fetchAll(PDO::FETCH_COLUMN);
    check($inside===[$third],'update_not_visible_inside_transaction');
    check($read()===[$next],'uncommitted_update_visible_outside');
    throw new RuntimeException('fixture_failure_after_write');
};
try {
    $save($next,$third);
    throw new LogicException('expected_failure_missing');
} catch (RuntimeException $e) {
    check($e->getMessage()==='fixture_failure_after_write','unexpected_write_failure');
}
check(!$pdo->inTransaction() && $read()===[$next] && count($cache)===2,'failed_write_not_rolled_back');
echo "PASS: actual metadata update rolled back after injected failure\n";

/* Duplicate private metadata rows must fail closed without modifying either. */
$duplicate=$other->prepare("INSERT INTO wp_postmeta (post_id,meta_key,meta_value) VALUES (10,'_atn_reviewed_coverage_v1',?)");
$duplicate->execute([$next]);
$duplicateId=(int)$other->lastInsertId();
$reject($next,$third,'stale_metadata');
check(!$pdo->inTransaction() && $read()===[$next,$next] && count($cache)===2,'duplicate_metadata_changed');
$other->exec('DELETE FROM wp_postmeta WHERE meta_id='.$duplicateId);
echo "PASS: duplicate metadata rejected without changes\n";

/* A concurrent unpublish is a distinct failure from a concurrent body edit. */
$db->beforeStart=static function() use ($other) {
    $other->exec("UPDATE wp_posts SET post_status='draft' WHERE ID=125");
};
$reject($next,$third,'stale_article');
check(!$pdo->inTransaction() && $read()===[$next] && count($cache)===2,'unpublished_article_wrote');
$other->exec("UPDATE wp_posts SET post_status='publish' WHERE ID=125");
check($save($next,$third)==='saved' && $read()===[$third] && count($cache)===3,'retry_after_rollback_failed');
echo "PASS: unpublish rejected and clean retry committed\n";
