const form = document.querySelector('#access');
const token = document.querySelector('#token');
const status = document.querySelector('#status');
const results = document.querySelector('#results');
const channelList = document.querySelector('#channels');
const opportunityList = document.querySelector('#opportunities');
const channelNames = {
  webOverall: 'بحث Google الإجمالي',
  webGenerativeAi: 'البحث التوليدي، جزء من الإجمالي',
  discover: 'Discover',
  googleNews: 'أخبار Google',
};

form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  results.hidden = true;
  channelList.replaceChildren();
  opportunityList.replaceChildren();
  status.textContent = 'جارٍ قراءة النتائج…';
  try {
    const response = await fetch('/.netlify/functions/growth', {
      headers: { authorization: 'Bearer ' + token.value },
      cache: 'no-store',
    });
    if (!response.ok) throw new Error();
    const report = await response.json();
    for (const [key, name] of Object.entries(channelNames)) {
      const row = report.channels[key];
      const item = document.createElement('li');
      item.textContent = !row ? name + ' — لم تُستورد بيانات'
        : row.status === 'no_rows' ? name + ' — لم تُرجع الخدمة صفوفًا للفترة'
        : name + ' — ' + row.clicksInRows + ' نقرة، ' + row.impressionsInRows + ' ظهور في الصفوف المستوردة';
      channelList.append(item);
    }
    for (const opportunity of report.opportunities) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = opportunity.page;
      link.textContent = 'المادة ' + opportunity.postId;
      item.append(link, ' — الأولوية ' + opportunity.priority);
      if (opportunity.potentialClicks > 0) item.append('، تقدير +' + opportunity.potentialClicks + ' نقرة');
      opportunityList.append(item);
    }
    status.textContent = report.from + ' — ' + report.to;
    results.hidden = false;
  } catch {
    status.textContent = 'تعذر تحميل اللقطة. تحقق من صلاحية القراءة وتوافر البيانات.';
  } finally {
    token.value = '';
    button.disabled = false;
  }
});
