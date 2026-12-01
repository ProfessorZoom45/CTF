(() => {
  if (window.self !== window.top) return;

  const trackUrl = new URL('../audio/Bloody_Rain_Iron_Forge_EQ_Looped.mp3', document.currentScript.src);
  const muteKey = 'ctf:background-music-muted';
  const positionKey = 'ctf:background-music-position';
  const music = document.createElement('audio');
  const button = document.createElement('button');
  let muted = readStorage('localStorage', muteKey) === 'true';

  music.hidden = true;
  music.loop = true;
  music.preload = 'none';
  music.volume = 0.35;
  button.type = 'button';
  button.className = 'ctf-music-toggle';
  document.body.append(music, button);

  function readStorage(storage, key) {
    try {
      return window[storage].getItem(key);
    } catch {
      return null;
    }
  }

  function writeStorage(storage, key, value) {
    try {
      window[storage].setItem(key, value);
    } catch {
      // The player still works when a browser blocks storage.
    }
  }

  function restorePosition() {
    const position = Number(readStorage('sessionStorage', positionKey));
    if (position > 0 && Number.isFinite(position)) music.currentTime = position;
  }

  function updateButton() {
    const playing = !muted && !music.paused;
    const label = playing ? 'Mute background music' : 'Play background music';
    button.textContent = playing ? '🔊' : '🔇';
    button.setAttribute('aria-label', label);
    button.title = label;
  }

  function stopWaitingForInteraction() {
    document.removeEventListener('click', retryOnInteraction, true);
    document.removeEventListener('keydown', retryOnInteraction, true);
  }

  function retryOnInteraction(event) {
    if (event.isTrusted && !button.contains(event.target)) playMusic();
  }

  async function playMusic() {
    if (muted || !music.paused) return;
    if (!music.hasAttribute('src')) {
      music.src = trackUrl.href;
      restorePosition();
    }

    try {
      const playback = music.play();
      updateButton();
      await playback;
      stopWaitingForInteraction();
    } catch (error) {
      if (!muted && error.name === 'NotAllowedError') {
        document.addEventListener('click', retryOnInteraction, true);
        document.addEventListener('keydown', retryOnInteraction, true);
      }
    }
    updateButton();
  }

  button.addEventListener('click', () => {
    muted = !music.paused;
    writeStorage('localStorage', muteKey, String(muted));
    if (muted) {
      stopWaitingForInteraction();
      music.pause();
      updateButton();
    } else {
      playMusic();
    }
  });

  music.addEventListener('play', updateButton);
  music.addEventListener('pause', updateButton);
  window.addEventListener('pagehide', () => {
    if (music.readyState >= HTMLMediaElement.HAVE_METADATA) {
      writeStorage('sessionStorage', positionKey, String(music.currentTime));
    }
    music.pause();
  });
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    const savedMute = readStorage('localStorage', muteKey);
    if (savedMute !== null) muted = savedMute === 'true';
    if (music.hasAttribute('src')) restorePosition();
    updateButton();
    playMusic();
  });

  updateButton();
  playMusic();
})();
