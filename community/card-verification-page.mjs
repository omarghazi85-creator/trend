// Development-only view; no automatic mount, assets, external calls or timers.
import {consumeCardFragment, verifyCard, renderVerification} from './card-verification.mjs';

const origin = 'https://arabiatrend.com';
const path = '/community/verify/';
const mounted = new WeakMap();

// The future local QR encoder receives this exact URL, not a remote QR service.
// The token is in the fragment, so it is not sent with the initial page request.
export function cardVerificationUrl(token) {
  if (typeof token !== 'string' || token.length !== 64 || !/^[a-f0-9]{64}$/.test(token)) {
    throw new TypeError('invalid_verification_token');
  }
  return origin + path + '#token=' + token;
}

function makeView(root) {
  const doc = root.ownerDocument;
  const element = (tag, text = '') => {
    const node = doc.createElement(tag);
    node.textContent = text;
    return node;
  };
  const section = element('section');
  section.setAttribute('lang','ar');
  section.setAttribute('dir','rtl');
  const heading = element('h1','التحقق من العضوية');
  const message = element('p');
  message.setAttribute('role','status');
  message.setAttribute('aria-live','polite');
  const list = element('dl');
  list.hidden = true;
  const nodes = {message};
  for (const [key,label] of [['level','المستوى'],['status','الحالة'],['expires_on','تاريخ الانتهاء']]) {
    const term = element('dt',label);
    const value = element('dd');
    nodes[key] = value;
    list.append(term,value);
  }
  const notice = element('p','العضوية لا تمثل اعتمادًا صحفيًا رسميًا');
  section.append(heading,message,list,notice);
  root.replaceChildren(section);
  return {nodes,list};
}

// Call only on the dedicated verification page, before third-party scripts.
// No token is placed into the DOM, browser storage, or an outgoing URL.
// One mount per root prevents duplicate quota-consuming requests.
export function mountCardVerification(root, {location, history, endpoint, send}) {
  if (mounted.has(root)) return mounted.get(root).run;
  const page = root.ownerDocument.defaultView;
  const record = {run:null,view:null,controller:null,page,onPageHide:null,onHashChange:null,abandonedHash:null};
  // A restored back/forward-cache page must not show a stale verification
  // result or resend a QR token. A new scan is an explicit user action.
  record.onPageHide = event => {
    if (mounted.get(root) !== record) return;
    if (event?.persisted) {
      // Keep the scan listener on a cached document, but discard all results.
      // Restoring the document itself must not resend a verification request.
      // Discard an unprocessed fragment navigation queued before pagehide.
      // Never send its token on restore, even if history replacement fails.
      if (location.hash) consumeCardFragment(location, history);
      record.abandonedHash = location.hash || null;
      clearView(record);
      record.run = Promise.resolve();
    } else {
      unmountCardVerification(root);
    }
    const notice = root.ownerDocument.createElement('p');
    notice.setAttribute('lang','ar');
    notice.setAttribute('dir','rtl');
    notice.setAttribute('role','status');
    notice.textContent = 'امسح رمز البطاقة مجددًا للتحقق من حالتها الحالية.';
    root.replaceChildren(notice);
  };
  // A new QR scan can navigate within the same document (fragment only).
  // Invalidate the previous view and pending result before consuming the new
  // fragment. replaceState does not emit hashchange; no polling or retries.
  record.onHashChange = event => {
    if (mounted.get(root) !== record) return;
    // Fragment navigations queue hashchange events. Ignore an event whose
    // destination has already been superseded or consumed via replaceState.
    // Otherwise a queued event can abort the newest scan and clear its view.
    if (typeof event?.newURL === 'string' && event.newURL !== location.href) return;
    if (record.abandonedHash && location.hash === record.abandonedHash) return;
    unmountCardVerification(root);
    void mountCardVerification(root, {location, history, endpoint, send});
  };
  mounted.set(root,record);
  page?.addEventListener('pagehide',record.onPageHide);
  page?.addEventListener('hashchange',record.onHashChange);
  const run = (async () => {
    // Clear the fragment before creating content or initiating a request.
    const token = consumeCardFragment(location, history);
    if (mounted.get(root) !== record) return;
    const view = record.view = makeView(root);
    const {nodes,list} = view;
    const display = result => {
      // A response from a previous scan must not repopulate a discarded view.
      if (mounted.get(root) !== record || record.view !== view) return;
      renderVerification(nodes,result);
      list.hidden = !result.level;
      // The disclaimer is permanently displayed in a separate paragraph.
      if (result.level) nodes.message.textContent = 'تم التحقق من بيانات العضوية';
    };
    if (!token || location.origin !== origin || location.pathname !== path || location.search) {
      display({message:'رمز التحقق غير صالح',level:'',status:'',expires_on:''});
      return;
    }
    nodes.message.textContent = 'جارٍ التحقق من العضوية';
    // Cancel response handling for an abandoned scan; this cannot undo a
    // request already processed by the server and never initiates a retry.
    const controller = new AbortController();
    record.controller = controller;
    try {
      const result = await verifyCard(token,endpoint,origin,(url,options) =>
        (send ?? globalThis.fetch)(url,{...options,signal:controller.signal}));
      // A new fragment may already be present before its queued hashchange
      // event runs. Never render the previous card under that new destination.
      if (location.hash || location.origin !== origin || location.pathname !== path || location.search) return;
      display(result);
    } finally {
      if (record.controller === controller) record.controller = null;
    }
  })();
  record.run = run;
  return run;
}

// The page host calls this when leaving the view or before a new explicit
// verification. Clear even detached nodes and ignore any in-flight result.
// No request, timer, storage or automatic retry is introduced.
export function unmountCardVerification(root) {
  const record = mounted.get(root);
  if (!record) return;
  mounted.delete(root);
  record.page?.removeEventListener('pagehide',record.onPageHide);
  record.page?.removeEventListener('hashchange',record.onHashChange);
  clearView(record);
  root.replaceChildren();
}

function clearView(record) {
  const view = record.view;
  record.view = null;
  const controller = record.controller;
  record.controller = null;
  controller?.abort();
  if (view) {
    const {nodes,list} = view;
    renderVerification(nodes,{message:'',level:'',status:'',expires_on:''});
    list.hidden = true;
  }
}
