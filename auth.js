/* Shared Clerk session and account controls for the landing and interview pages. */
(() => {
  const appButton = document.getElementById('account-auth-btn');
  const buttons = appButton ? [appButton] : [
    'nav-signin-btn', 'hero-signin-btn', 'final-signin-btn',
  ].map(id => document.getElementById(id)).filter(Boolean);
  if (!buttons.length) return;
  const signUpButtons = [...document.querySelectorAll('[data-clerk-sign-up]')];

  const status = document.getElementById(appButton ? 'account-auth-status' : 'auth-status-note');
  const accountState = document.getElementById('account-sub');
  const practiceLink = document.getElementById('practice-link');
  const setupLink = document.getElementById('account-setup-link');
  const setupUrl = window.ADAPTIQ_CONFIG?.accountSetupUrl;
  const supervisorLink = document.getElementById('account-supervisor-link');
  const publishableKey = window.ADAPTIQ_CONFIG?.clerkPublishableKey?.trim();
  let clerk;
  let busy = false;
  let lastUserId;
  let reloading = false;

  function setEnabled(enabled) {
    [...buttons, ...signUpButtons].forEach(button => { button.disabled = !enabled; });
  }

  function resetInterviewPage() {
    if (reloading) return;
    reloading = true;
    setEnabled(false);
    document.body.style.display = 'none';
    window.location.reload();
  }

  function clearInterviewDraft() {
    try { sessionStorage.removeItem('adaptiq.interview-setup.draft'); } catch {}
    window.AdaptIQ_OnboardingActivity?.clearPendingEvents();
  }

  if (appButton) {
    window.addEventListener('pageshow', event => {
      if (event.persisted) resetInterviewPage();
    });
  }

  function render(user) {
    if (reloading) return;
    const userId = user?.id ?? null;
    const identityChanged = lastUserId !== userId;
    if (appButton && lastUserId !== undefined && identityChanged) {
      // A fresh document drops the previous account's interview, resume and review state.
      clearInterviewDraft();
      resetInterviewPage();
      return;
    }
    lastUserId = userId;
    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('adaptiq:auth-state', {
        detail: { signedIn: Boolean(user), userId },
      }));
    }

    const email = user?.primaryEmailAddress?.emailAddress;
    const identity = email || user?.fullName;
    const description = user ? (identity ? `Signed in as ${identity}` : 'Signed in') : 'Not signed in';
    for (const button of buttons) {
      const label = button.querySelector('span') || button;
      label.textContent = user ? 'Sign Out' : 'Sign In';
    }
    signUpButtons.forEach(button => { button.style.display = user ? 'none' : ''; });
    if (setupLink && setupUrl) {
      setupLink.href = setupUrl;
      setupLink.hidden = !user;
    }
    if (appButton) {
      document.getElementById('account-name').textContent = user?.fullName || user?.firstName || email || (user ? 'Account' : 'Guest');
      document.getElementById('account-btn-label').textContent = user?.firstName || (user ? 'Account' : 'Profile');
      accountState.textContent = description;
      for (const id of ['account-avatar-sm', 'account-avatar-lg']) {
        const avatar = document.getElementById(id);
        avatar.textContent = (user?.firstName || email || (user ? 'A' : 'G'))[0].toUpperCase();
      }
      status.textContent = '';
    } else {
      status.textContent = description;
      practiceLink.textContent = user ? 'Open Practice Interview' : 'Practice as a Guest';
    }
    if (identityChanged) {
      window.AdaptIQ_Tracker?.refreshAccount();
      if (appButton && userId && window.AdaptIQ_API) {
        void window.AdaptIQ_API.authenticatedFetch('/api/user/preferences', {
          notifyOnUnauthorized: false,
        }).then(async response => {
          if (!response.ok) return;
          const preferences = await response.json();
          if (!reloading && lastUserId === userId) window.AdaptIQ_PracticePreferences = preferences;
        }).catch(() => {});
        void window.AdaptIQ_API.authenticatedFetch('/api/onboarding-progress/organizations', {
          notifyOnUnauthorized: false,
        }).then(async response => {
          if (!response.ok) return;
          const { organizations } = await response.json();
          if (!reloading && lastUserId === userId && supervisorLink) {
            supervisorLink.hidden = !organizations.length;
          }
        }).catch(() => {});
      }
    }
    setEnabled(!busy);
  }

  function loadScript(url, attributes = {}) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = url;
      script.crossOrigin = 'anonymous';
      for (const [name, value] of Object.entries(attributes)) script.setAttribute(name, value);
      script.onload = resolve;
      script.onerror = () => reject(new Error('Could not load Clerk'));
      document.head.appendChild(script);
    });
  }

  async function loadClerk() {
    if (!/^pk_(?:test|live)_[A-Za-z0-9+/=]+$/.test(publishableKey || '')) {
      throw new Error('Clerk publishable key is missing or invalid');
    }
    const decoded = atob(publishableKey.split('_')[2]);
    if (!/^[a-z0-9.-]+\.[a-z0-9-]+\$$/i.test(decoded)) {
      throw new Error('Invalid Clerk Frontend API hostname');
    }
    const cdn = `https://${decoded.slice(0, -1)}/npm/@clerk`;
    await loadScript(`${cdn}/ui@1/dist/ui.browser.js`);
    await loadScript(`${cdn}/clerk-js@6/dist/clerk.browser.js`, {
      'data-clerk-publishable-key': publishableKey,
    });
    clerk = window.Clerk;
    await clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });
    window.AdaptIQ_Auth = clerk;
    clerk.addListener(({ user }) => {
      if (user !== undefined) render(user);
    });
    render(clerk.user ?? null);
  }

  async function handleAccountAction(event) {
    if (busy || reloading) return;
    if (!clerk.user) {
      const currentUrl = new URL(window.location.href);
      const isAccountPage = /(?:app|onboarding-dashboard)\.html$/.test(currentUrl.pathname);
      const practiceUrl = isAccountPage
        ? currentUrl.href
        : new URL('app.html', currentUrl.href).href;
      const creatingAccount = signUpButtons.includes(event.currentTarget);
      try {
        if (creatingAccount) {
          clerk.openSignUp({ forceRedirectUrl: practiceUrl, signInForceRedirectUrl: practiceUrl });
        } else {
          clerk.openSignIn({ forceRedirectUrl: practiceUrl, signUpForceRedirectUrl: practiceUrl });
        }
      } catch (error) {
        console.warn('[Auth] Clerk account form failed:', error);
        status.textContent = creatingAccount
          ? 'Account creation could not open. Please try again.'
          : 'Sign-in could not open. Please try again.';
      }
      return;
    }
    busy = true;
    setEnabled(false);
    status.textContent = 'Signing out…';
    try {
      const landingUrl = new URL('index.html', window.location.href).href;
      await clerk.signOut({ redirectUrl: landingUrl });
      clearInterviewDraft();
      window.location.replace(landingUrl);
    } catch (error) {
      console.warn('[Auth] Clerk sign-out failed:', error);
      busy = false;
      setEnabled(true);
      status.textContent = 'Sign-out failed. Please try again.';
    }
  }

  setEnabled(false);
  status.textContent = 'Checking sign-in…';
  window.AdaptIQAuthReady = loadClerk().then(() => {
    [...buttons, ...signUpButtons].forEach(button => button.addEventListener('click', handleAccountAction));
  }).catch(error => {
    console.warn('[Auth] Clerk unavailable:', error);
    if (accountState) accountState.textContent = 'Sign-in unavailable';
    status.textContent = 'Sign-in is unavailable. You can still practice as a guest.';
  });
})();
