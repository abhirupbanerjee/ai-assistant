chrome.action.onClicked.addListener(async tab => {
  if (!tab.id || !/^https?:/.test(tab.url || '') || tab.incognito) {
    await chrome.action.setBadgeText({tabId:tab.id,text:'N/A'});
    return;
  }
  const nonce = crypto.randomUUID();
  await chrome.storage.session.set({[nonce]: {id:tab.id, windowId:tab.windowId, url:tab.url}});
  await chrome.windows.create({type:'popup',width:520,height:760,url:chrome.runtime.getURL('review.html#'+nonce)});
});
