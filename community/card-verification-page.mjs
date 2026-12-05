// Development-only view; no automatic mount, assets, external calls or timers.
import {consumeCardFragment, verifyCard, renderVerification} from './card-verification.mjs';

const origin = 'https://arabiatrend.com';
const path = '/community/verify/';
const mounted = new WeakMap();

// The future local QR encoder receives this exact URL, not a remote QR service.
// The token is in the fragment, so it is not sent with the initial page request.
export function cardVerificationUrl(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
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
  if (mounted.has(root)) return mounted.get(root);
  const run = (async () => {
    // Clear the fragment before creating content or initiating a request.
    const token = consumeCardFragment(location, history);
    const {nodes,list} = makeView(root);
    const display = result => {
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
    display(await verifyCard(token,endpoint,origin,send));
  })();
  mounted.set(root,run);
  return run;
}
