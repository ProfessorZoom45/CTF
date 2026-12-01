(() => {
  const legacy = 'https://carry-the-flame-online.dr-zoom.chatgpt.site';
  const oracle = 'https://ctf-play.193-122-174-254.sslip.io';
  const local = ['127.0.0.1','localhost','[::1]'].includes(location.hostname);
  const ownAccounts = local || location.origin === oracle;
  const sameSite = ownAccounts || location.origin === legacy;
  const accountURL = new URL('/account/',ownAccounts ? location.origin : oracle).href;
  for (const link of document.querySelectorAll('[data-ctf-account]')) link.href = accountURL;
  const announcement = document.querySelector('[data-ctf-site-notice]');
  if (ownAccounts && announcement) {
    fetch('/api/site-status',{cache:'no-store'})
      .then(response => response.ok ? response.json() : null)
      .then(status => {
        if (typeof status?.announcement === 'string' && status.announcement) {
          announcement.textContent = status.announcement;
          announcement.hidden = false;
        }
      }).catch(() => {});
  }

  let profile = {status:sameSite ? 'loading' : 'guest',settings:{},decks:[]};
  let pendingSettings = {};
  let savingSettings = false;
  const signal = (state, message) => document.dispatchEvent(new CustomEvent('ctf-profile-settings', {detail:{state,message}}));

  const ready = sameSite ? fetch('/api/profile',{credentials:'same-origin',cache:'no-store'})
    .then(async response => {
      if (!response.ok) throw new Error('Profile unavailable');
      const data = await response.json();
      if (data.signedIn && Array.isArray(data.decks)) {
        profile = {status:'signedIn',key:data.key,csrfToken:data.csrfToken,settings:data.settings || {},decks:data.decks};
      } else {
        profile.status = 'guest';
      }
      return profile;
    }).catch(() => {
      profile.status = local ? 'guest' : 'unavailable';
      return profile;
    }) : Promise.resolve(profile);

  async function write(payload, keepalive = false) {
    const headers = {'Content-Type':'application/json','X-CTF-Profile':profile.key};
    if (profile.csrfToken) headers['X-CSRFToken'] = profile.csrfToken;
    const response = await fetch('/api/profile',{
      method:'POST',credentials:'same-origin',keepalive,
      headers,body:JSON.stringify(payload),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body) throw new Error(body?.error || 'Unable to save to your profile.');
    return body;
  }

  async function saveDeck(deck, id) {
    const result = await write({action:'saveDeck',deck,id});
    profile.decks = [result.deck,...profile.decks.filter(item => item.id !== result.deck.id)];
    return result.deck;
  }

  async function deleteDeck(id) {
    await write({action:'deleteDeck',id});
    profile.decks = profile.decks.filter(deck => deck.id !== id);
  }

  async function flushSettings() {
    if (savingSettings || !Object.keys(pendingSettings).length) return;
    savingSettings = true;
    signal('pending','Saving settings to your profile…');
    try {
      while (Object.keys(pendingSettings).length) {
        const patch = pendingSettings;
        pendingSettings = {};
        try {
          const result = await write({action:'saveSettings',settings:patch},true);
          profile.settings = {...result.settings,...pendingSettings};
        } catch (error) {
          pendingSettings = {...patch,...pendingSettings};
          throw error;
        }
      }
      signal('saved','Settings saved to your profile.');
    } catch (error) {
      signal('error',error.message || 'Settings could not be saved.');
    } finally {
      savingSettings = false;
    }
  }

  function saveSettings(patch) {
    if (profile.status !== 'signedIn') return;
    Object.assign(profile.settings,patch);
    Object.assign(pendingSettings,patch);
    void flushSettings();
  }

  window.addEventListener('online',flushSettings);
  window.addEventListener('pageshow',event => {
    if (sameSite && event.persisted) location.reload();
  });
  window.CTF_PROFILE = {ready,accountURL,get current() { return profile; },saveDeck,deleteDeck,saveSettings,flushSettings};
})();
