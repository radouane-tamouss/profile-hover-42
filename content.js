const DEBUG = true; // Disabled automatically in store builds
const ALLOWED_GUILD_IDS = new Set(['788078738905628682']);
let only1337Server = false;
let cardVisible = false;
let initialized = false;
let activeRequestId = 0;
let lastClickRequest = { login: null, at: 0 };

function setOnly1337Server(enabled) {
  only1337Server = Boolean(enabled);
  if (!isAllowedServer() && cardVisible) removeCard();
}

function isAllowedServer() {
  if (!only1337Server) return true;
  const host = window.location?.hostname || '';
  if (!host || !/(^|\.)discord\.com$/i.test(host)) return true;
  const match = (window.location.pathname || '').match(/^\/channels\/(\d+)(?:\/|$)/);
  return Boolean(match && ALLOWED_GUILD_IDS.has(match[1]));
}

// The popup loads this file only to draw cards, so page listeners stay off there
function isExtensionPage() {
  return /-extension:$/.test(window.location?.protocol || '');
}

// Helper function to log in development
function debugLog(message) {
  if (DEBUG) {
    console.log(`42 Profile Extension: ${message}`);
  }
}

// Discord UI junk glued onto profile names (labels + values)
const DISCORD_UI_NOISE = [
  /Add Note \(only visible to you\)/gi,
  /Server Tag\s*:?\s*\S*/gi,
  /Pronouns\s*:?\s*[^\n]*/gi,
  /Account Age/gi,
  /HypeSquad( Balance)?/gi,
  /Member Since/gi,
  /Display Name/gi,
  /Username/gi,
  /Custom Status/gi,
  /Add Friend/gi,
  /Send Message/gi,
  /Remove Friend/gi,
  /View Full Profile/gi,
  /Server Profile/gi,
  /Copy User(name| ID)/gi,
  /\bMute\b/gi,
  /\bBlock\b/gi,
  /\bReport\b/gi,
  /\bMessage\b/gi,
];

function cleanDiscordName(raw) {
  let name = (raw || '').replace(/\u00a0/g, ' ');

  // Split camelCase / PascalCase glued UI: se7tlilServer → se7tlil Server
  name = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  // Split digit→letter glue sometimes: m411kPronouns already handled above

  for (const pattern of DISCORD_UI_NOISE) {
    name = name.replace(pattern, ' ');
  }

  return name.replace(/\s+/g, ' ').trim();
}

function isValid42Login(value) {
  return (
    typeof value === 'string' &&
    value.length >= 3 &&
    value.length <= 20 &&
    /^[a-z][a-z0-9_-]*$/.test(value)
  );
}

// 42 nicknames look like "Name [login]". Case-sensitive on purpose, so server
// tags such as [DBZ] are not mistaken for a login.
function findBracketLogin(text) {
  const match = (text || '').match(/\[\s*([a-z][a-z0-9_-]{2,19})\s*\]/);
  return match ? match[1] : null;
}

// Parse Discord username to extract 42 login
function extract42Login(discordName) {
  debugLog(`Parsing name: ${discordName}`);

  // Prefer [login] style nicknames used at 42 (case-sensitive so [DBZ] is skipped)
  const rawBracket = findBracketLogin(discordName);
  if (rawBracket) {
    debugLog(`Found valid login in brackets: ${rawBracket}`);
    return rawBracket;
  }

  const cleaned = cleanDiscordName(discordName);
  debugLog(`Cleaned name: ${cleaned}`);

  const cleanedBracket = findBracketLogin(cleaned);
  if (cleanedBracket) {
    debugLog(`Found valid login in cleaned brackets: ${cleanedBracket}`);
    return cleanedBracket;
  }

  // Whole cleaned string (ignoring optional leading @) is a lowercase 42 login
  const whole = cleaned.replace(/^@/, '');
  if (isValid42Login(whole)) {
    debugLog(`Using whole name as login: ${whole}`);
    return whole;
  }

  // Only match already-lowercase tokens so capitalized display names or UI labels
  // (e.g. "John Doe", "Settings") are not mistaken for 42 logins.
  const words = cleaned
    .split(/[\s|/·•,:]+/)
    .map((w) => w.replace(/^@/, ''))
    .filter(Boolean);

  for (const word of words) {
    if (isValid42Login(word)) {
      debugLog(`Found valid login in words: ${word}`);
      return word;
    }
  }

  debugLog(`No valid 42 login found in Discord name: ${discordName}`);
  return null;
}

// Prefer specific username selectors; avoid ultra-broad "[class*=name]"
const DISCORD_USERNAME_SELECTORS = [
  '[class*="username"]',
  '[class*="nickname"]',
  '[class*="mention"]',
  'h1[data-text-variant*="heading"]',
  'h2[data-text-variant*="heading"]',
  'span[data-text-variant*="heading"]',
  '[class*="userTag"]',
  '[class*="displayName"]',
];

// Discord profile card / user popout selectors (hash suffixes change often)
const DISCORD_PROFILE_CARD_SELECTORS = [
  '[class*="userPopout"]',
  '[class*="user-profile"]',
  '[class*="userProfile"]',
  '[class*="profilePanel"]',
  '[aria-label*="User Profile"]',
];

function findActiveDiscordPopout() {
  for (const selector of DISCORD_PROFILE_CARD_SELECTORS) {
    const elements = document.querySelectorAll(selector);
    if (elements.length > 0) return elements[elements.length - 1];
  }
  return null;
}

function requestProfileForClick(username, anchorEl) {
  if (!isAllowedServer()) return;
  const now = Date.now();
  if (lastClickRequest.login === username && now - lastClickRequest.at < 500) {
    debugLog(`Skipping duplicate click/observer request for ${username}`);
    return;
  }
  lastClickRequest = { login: username, at: now };
  const requestId = ++activeRequestId;

  chrome.runtime.sendMessage(
    { action: 'fetchUserProfile', username },
    (response) => {
      if (requestId !== activeRequestId) return;
      if (chrome.runtime.lastError) {
        console.log('1337 Discord Profile Hover:', chrome.runtime.lastError.message);
        return;
      }
      if (response && response.success && response.data) {
        debugLog(`Received data for ${username}`);
        showCard(response.data, anchorEl);
      } else if (response && response.error) {
        console.log(`1337 Discord Profile Hover: ${response.error}`);
        if (response.code === 'login_required' && anchorEl.isConnected) {
          showStatusCard(username, anchorEl, response.error, { fromHover: false });
        }
      }
    }
  );
}

// Automatically process username when Discord profile card appears
const profileCardObserver = new MutationObserver((mutations) => {
  if (!isAllowedServer()) {
    if (cardVisible) removeCard();
    return;
  }
  for (const mutation of mutations) {
    // Check for added nodes (Discord profile card appearing)
    if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
      // Check added nodes for profile cards
      for (const node of mutation.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          // Try all our selectors to find Discord profile cards
          let profileCard = null;
          for (const selector of DISCORD_PROFILE_CARD_SELECTORS) {
            if (node.matches && node.matches(selector)) {
              profileCard = node;
              break;
            } else if (node.querySelector) {
              const foundCard = node.querySelector(selector);
              if (foundCard) {
                profileCard = foundCard;
                break;
              }
            }
          }

          if (profileCard) {
            debugLog('Discord profile card detected via observer!');
            
            // Prefer short, specific name nodes — Discord nests tags/pronouns under username wrappers
            let usernameElement = null;
            const nameCandidates = [];
            for (const selector of DISCORD_USERNAME_SELECTORS) {
              profileCard.querySelectorAll(selector).forEach((el) => {
                const text = (el.textContent || '').trim();
                if (!text || text.length > 80) return;
                nameCandidates.push({ el, text, len: text.length });
              });
            }
            // Also try headings
            profileCard.querySelectorAll('h1, h2, h3').forEach((el) => {
              const text = (el.textContent || '').trim();
              if (!text || text.length > 80) return;
              nameCandidates.push({ el, text, len: text.length });
            });

            nameCandidates.sort((a, b) => a.len - b.len);
            if (nameCandidates.length > 0) {
              usernameElement = nameCandidates[0].el;
              debugLog(
                `Found username element (shortest): ${nameCandidates[0].text}`
              );
            }

            // Build candidate text from username element + whole card (fallback)
            const candidates = [];
            if (usernameElement) {
              candidates.push(usernameElement.textContent.trim());
            }
            // Headings inside the popout are usually the display name
            profileCard.querySelectorAll('h1, h2, h3, [class*="nickname"], [class*="username"]').forEach((el) => {
              const t = el.textContent?.trim();
              if (t) candidates.push(t);
            });
            // Last resort: first ~200 chars of the card
            const cardText = (profileCard.innerText || '').trim();
            if (cardText) candidates.push(cardText.slice(0, 200));

            // A [login] anywhere beats the Discord handle, which is often shorter
            let username = candidates.map(findBracketLogin).find(Boolean) || null;
            let anchorEl = usernameElement || profileCard;
            for (const candidate of candidates) {
              if (username) break;
              debugLog(`Trying profile card candidate: ${candidate}`);
              username = extract42Login(candidate);
            }

            if (username) {
              debugLog(`Extracted 42 login: ${username}`);
              requestProfileForClick(username, anchorEl);
            } else {
              debugLog('Could not extract a 42 login from Discord profile card');
            }
            
            // Process only the first detected profile card to avoid duplicates
            break;
          }
        }
      }
    }
    
    // Check for removed nodes (Discord profile card disappearing)
    if (mutation.type === 'childList' && mutation.removedNodes.length > 0) {
      for (const node of mutation.removedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          // Check if the removed node is a Discord profile card
          let isDiscordCard = false;
          
          if (node.matches) {
            // Check if the node itself matches any of our selectors
            for (const selector of DISCORD_PROFILE_CARD_SELECTORS) {
              if (node.matches(selector)) {
                isDiscordCard = true;
                break;
              }
            }
          }
          
          // Also check if the node contains any profile card elements
          if (!isDiscordCard && node.querySelector) {
            for (const selector of DISCORD_PROFILE_CARD_SELECTORS) {
              if (node.querySelector(selector)) {
                isDiscordCard = true;
                break;
              }
            }
          }
          
          // If a Discord profile card was removed and our card is visible, remove ours too
          if (isDiscordCard && cardVisible && !isPointerOnCard() && !document.querySelector('.tooltip-42[data-hover]')) {
            debugLog('Discord profile card removed, removing 42 profile card');
            removeCard();
            break;
          }
        }
      }
    }
  }
});

// Start observing the document for Discord profile cards
function init() {
  if (initialized || !document.body || isExtensionPage()) return;
  initialized = true;
  debugLog('Starting Discord profile card observer');
  profileCardObserver.observe(document.body, {
    childList: true,
    subtree: true,
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}

// Single click handler for opening cards on username click or dismissing outside clicks
document.addEventListener('click', (event) => {
  if (isExtensionPage()) return;
  if (!isAllowedServer()) {
    if (cardVisible) removeCard();
    return;
  }
  if (!(event.target instanceof Element)) return;
  debugLog('Click detected');
  cancelPendingHover();

  if (event.target.closest('.tooltip-42')) return;

  // Try to find a username element among ancestors
  let usernameElement = null;
  for (const selector of DISCORD_USERNAME_SELECTORS) {
    const element = event.target.closest(selector);
    if (element) {
      usernameElement = element;
      debugLog(`Found username element with selector: ${selector}`);
      break;
    }
  }

  // If no username element found using selectors, check if the clicked element itself might be relevant
  if (!usernameElement) {
    const text = event.target.textContent?.trim();
    if (text && text.length > 0 && text.length <= 80 && (findBracketLogin(text) || isValid42Login(text.replace(/^@/, '')))) {
      usernameElement = event.target;
      debugLog(`Using clicked element directly: ${text}`);
    }
  }

  if (!usernameElement) {
    if (cardVisible) {
      const clickedInDiscordCard = DISCORD_PROFILE_CARD_SELECTORS.some((selector) =>
        Boolean(event.target.closest(selector))
      );
      if (!clickedInDiscordCard || !findActiveDiscordPopout()) {
        removeCard();
      }
    }
    return;
  }

  // Get text content
  let discordName = usernameElement.textContent.trim();

  // Remove Discord mention formatting if present
  discordName = discordName.replace(/^<@!?&?(\d+)>$/, '').trim();
  debugLog(`Detected Discord name: ${discordName}`);

  // Extract 42 login from the Discord name
  const username = extract42Login(discordName);

  if (username) {
    debugLog(`Extracted 42 login: ${username}`);
    requestProfileForClick(username, usernameElement);
  } else {
    debugLog(`No valid 42 login found in: ${discordName}`);
  }
});

function isPointerOnCard() {
  return Boolean(document.querySelector('.tooltip-42:hover'));
}

// Function to remove the card
function removeCard() {
  activeRequestId += 1;
  const card = document.querySelector('.tooltip-42');
  if (card) {
    card.remove();
    cardVisible = false;
    // Also clear the visibility checker
    clearVisibilityChecker();
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
}

function safeHref(url) {
  if (typeof url !== 'string') return '#';
  if (url === '#' || /^https?:\/\//i.test(url)) return escapeHtml(url);
  return '#';
}

function renderProjectList(rows) {
  return rows
    .map(
      (project) => `<li class="project ${project.state}">
        <span class="project-name">${escapeHtml(project.name)}</span>
        <span class="project-mark">${escapeHtml(project.mark ?? '–')}</span>
      </li>`
    )
    .join('');
}

function buildActiveProjectRows(user) {
  return renderProjectList(
    (user.current_projects || []).map((p) => ({ ...p, state: 'active', mark: 'in progress' }))
  );
}

function buildCompletedProjectRows(user) {
  return renderProjectList(
    (user.recent_projects || []).map((p) => ({ ...p, state: p.validated ? 'passed' : 'failed' }))
  );
}

// Everything that comes from the API is escaped before it reaches innerHTML
function buildCardMarkup(user) {
  const level = Number(user.level) || 0;
  const percentage = Math.round((level % 1) * 100);
  const pool = [user.pool_month, user.pool_year].filter(Boolean).join(' ');
  const daysLeft = user.blackholed_at
    ? Math.ceil((Date.parse(user.blackholed_at) - Date.now()) / 86400000)
    : 0;

  const meta = [user.staff ? 'Staff' : null, user.alumni ? 'Alumni' : null, user.grade, user.campus]
    .filter(Boolean)
    .map((item) => `<span>${escapeHtml(item)}</span>`)
    .join('');

  const compactSummary = [
    `<span>${escapeHtml(user.correction_point ?? 0)} pts</span>`,
    `<span>${escapeHtml(user.wallet ?? 0)} ₳</span>`,
    daysLeft > 0 ? `<span class="${daysLeft < 30 ? 'urgent' : ''}">${daysLeft}d BH</span>` : '',
  ]
    .filter(Boolean)
    .join('');

  const facts = [
    ['Evaluation points', user.correction_point ?? 0],
    ['Wallet', `${user.wallet ?? 0} ₳`],
    ['Projects validated', user.validated_count],
    ['Pool', pool.charAt(0).toUpperCase() + pool.slice(1)],
    ['Blackhole', daysLeft > 0 ? `${daysLeft} days` : null],
  ]
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(
      ([label, value]) => `<div class="fact ${
        label === 'Blackhole' && daysLeft < 30 ? 'urgent' : ''
      }"><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`
    )
    .join('');

  const skills = (user.skills || [])
    .map(
      (skill) => `<li class="skill"><span>${escapeHtml(skill.name)}</span><span class="num">${Number(skill.level).toFixed(2)}</span></li>`
    )
    .join('');

  const activeProjects = buildActiveProjectRows(user);
  const completedProjects = buildCompletedProjectRows(user);
  const expandedContent = [
    facts ? `<dl>${facts}</dl>` : '',
    buildSection('Recent projects', completedProjects && `<ul>${completedProjects}</ul>`),
    buildSection('Top skills', skills && `<ul>${skills}</ul>`),
  ]
    .filter(Boolean)
    .join('');

  const intraUrl = safeHref(user.intra_url);

  return `
    <div class="card-header">
      <div class="img-placeholder">Loading...</div>
      <div class="user-info">
        <div class="identity">
          <strong><a href="${intraUrl}" target="_blank" rel="noopener">${escapeHtml(user.display_name || user.login)}</a></strong>
        </div>
        <div class="sub-identity">
          <span class="login-group">
            <span class="login">${escapeHtml(user.login)}</span>
            <button type="button" class="copy-login-button" aria-label="Copy login" title="Copy login">
              <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                <rect x="5.5" y="5.5" width="8" height="8" rx="1.5"></rect>
                <path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"></path>
              </svg>
            </button>
          </span>
          <span class="presence ${user.location ? 'online' : ''}">${escapeHtml(user.location || 'Away')}</span>
        </div>
        <span class="chips">${meta}</span>
      </div>
      <button type="button" class="close-button" aria-label="Close">×</button>
    </div>
    <div class="tooltip-details">
      <div class="level">
        <div class="level-row">
          <span>Level <span class="num">${level.toFixed(2)}</span></span>
          <span class="muted">${escapeHtml(user.cursus_name)}</span>
        </div>
        <div class="level-progress-container">
          <div class="level-progress-bar" data-percentage="${percentage}" style="width: 0%;"></div>
        </div>
      </div>
      <div class="compact-summary">${compactSummary}</div>
      ${buildSection('In progress', activeProjects && `<ul>${activeProjects}</ul>`)}
      ${expandedContent ? `<div class="expanded-details">${expandedContent}</div>` : ''}
    </div>
    <div class="card-actions">
      <a href="${intraUrl}" target="_blank" rel="noopener" class="profile-link">Open on intra</a>
      ${user.email ? `<a href="mailto:${escapeHtml(user.email)}" class="profile-link secondary email-link" title="${escapeHtml(user.email)}">Email</a>` : ''}
      <button type="button" class="refresh-button" aria-label="Refresh profile" title="Refresh profile">↻</button>
      ${expandedContent ? '<button type="button" class="toggle-expand" aria-expanded="false">More</button>' : ''}
    </div>
  `;
}

function buildSection(title, body) {
  return body ? `<section><h4>${title}</h4>${body}</section>` : '';
}

// The coalition needs its own API request, so it is added once the card is up
function showCoalition(card, user) {
  function apply(coalition) {
    if (!coalition || !/^#[0-9a-f]{3,8}$/i.test(coalition.color || '')) return;
    card.style.setProperty('--accent', coalition.color);
    const chip = document.createElement('span');
    chip.className = 'chip coalition-tag';
    chip.textContent = coalition.name;
    card.querySelector('.chips')?.prepend(chip);
  }

  if (user.coalition !== undefined) {
    apply(user.coalition);
    return;
  }
  if (!user.id) return;
  chrome.runtime.sendMessage({ action: 'fetchCoalition', userId: user.id }, (response) => {
    if (chrome.runtime.lastError || !response?.success || !card.isConnected) return;
    user.coalition = response.coalition;
    apply(user.coalition);
  });
}

// Function to show card with user data
// With a container (the popup search) the card sits inside it instead of floating
function showCard(userData, targetElement, { fromHover = false, expanded = false, container = null } = {}) {
  debugLog("Showing card for: " + userData.login);
  
  // Remove any existing card
  removeCard();
  
  // Ensure we have the required data
  if (!userData || !userData.login) {
    debugLog("No valid user data received");
    return;
  }
  
  // Create the card element
  const card = document.createElement('div');
  card.className = expanded ? 'tooltip-42 card-style is-expanded' : 'tooltip-42 card-style';
  if (fromHover) {
    card.dataset.hover = 'true';
    card.addEventListener('mouseenter', cancelHide);
    card.addEventListener('mouseleave', scheduleHide);
  }

  const cardContent = buildCardMarkup(userData);

  card.innerHTML = cardContent;
  
  showCoalition(card, userData);

  // Position card based on available space
  function positionCard(card, targetRect, discordPopout) {
    if (container) return;
    // Get actual card dimensions after it's in the DOM
    const cardRect = card.getBoundingClientRect();
    const cardHeight = cardRect.height;
    const cardWidth = cardRect.width;
    
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    
    // Default position values
    let top, left;
    
    if (discordPopout) {
      // Position relative to Discord's popout
      const popoutRect = discordPopout.getBoundingClientRect();
      
      // Horizontal positioning - try right side first with 8px margin
      left = popoutRect.right + 8;
      
      // If card would go off-screen horizontally, try left side
      if (left + cardWidth > viewportWidth - 10) {
        left = Math.max(10, popoutRect.left - cardWidth - 8);
      }
      
      // Vertical positioning - align to popout top by default
      top = popoutRect.top;
      
      // Ensure the card is fully visible vertically
      if (top + cardHeight > viewportHeight - 10) {
        // If the card would go below the viewport, adjust top position
        // Use min to ensure we don't position above the viewport
        top = Math.max(10, Math.min(top, viewportHeight - cardHeight - 10));
      }
    } else {
      // Fallback positioning relative to target element
      
      // Horizontal positioning - try right side with 8px margin
      left = targetRect.right + 8;
      
      // If that puts the card off-screen, try left side
      if (left + cardWidth > viewportWidth - 10) {
        left = Math.max(10, targetRect.left - cardWidth - 8);
      }
      
      // Vertical positioning relative to target
      // Place card centered on target vertically when possible
      const targetCenter = targetRect.top + (targetRect.height / 2);
      top = targetCenter - (cardHeight / 2);
      
      // Adjust if card would go outside viewport
      if (top < 10) {
        top = 10; // Keep margin from top
      } else if (top + cardHeight > viewportHeight - 10) {
        top = Math.max(10, viewportHeight - cardHeight - 10);
      }
    }
    
    // Apply position
    card.style.position = 'fixed';
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    
    debugLog(`Positioned card at ${left}px, ${top}px (card: ${cardWidth}x${cardHeight}px)`);
  }

  // Get target element position
  const targetRect = targetElement.getBoundingClientRect();
  
  // Find Discord's user popout if it exists
  // A hover card sits next to the hovered name, not next to a Discord popout
  const discordPopout = fromHover ? null : findActiveDiscordPopout();
  debugLog(`Discord popout found: ${discordPopout !== null}`);
  
  // Add to DOM before positioning so we can get actual dimensions
  (container || document.body).appendChild(card);
  cardVisible = true;
  
  // Position the card after it's added to DOM
  positionCard(card, targetRect, discordPopout);
  
  // Add animation for progress bar
  setTimeout(() => {
    const progressBar = card.querySelector('.level-progress-bar');
    if (progressBar) {
      // Get the stored percentage
      const targetPercentage = progressBar.getAttribute('data-percentage') || '0';
      
      // Force a reflow to ensure the animation works
      void progressBar.offsetWidth;
      
      // Then animate to the actual percentage
      progressBar.style.transition = 'width 0.6s cubic-bezier(0.06, 0.67, 0.37, 0.99)';
      progressBar.style.width = `${targetPercentage}%`;
    }
  }, 50);
  
  // Add click handler for close button
  const closeButton = card.querySelector('.close-button');
  if (closeButton) {
    closeButton.addEventListener('click', (e) => {
      e.stopPropagation();
      removeCard();
    });
  }

  // Copy 42 login to clipboard with brief confirmation
  const copyButton = card.querySelector('.copy-login-button');
  if (copyButton) {
    const iconHtml = copyButton.innerHTML;
    let resetTimer = null;
    copyButton.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(userData.login);
        copyButton.classList.add('copied');
        copyButton.textContent = '✓';
        copyButton.title = 'Copied';
        clearTimeout(resetTimer);
        resetTimer = setTimeout(() => {
          if (!copyButton.isConnected) return;
          copyButton.classList.remove('copied');
          copyButton.innerHTML = iconHtml;
          copyButton.title = 'Copy login';
        }, 1200);
      } catch {
        debugLog('Could not copy login to clipboard');
      }
    });
  }

  // Toggle compact vs expanded card view and keep card within viewport
  const toggleExpand = card.querySelector('.toggle-expand');
  if (toggleExpand) {
    if (expanded) {
      toggleExpand.setAttribute('aria-expanded', 'true');
      toggleExpand.textContent = 'Less';
    }
    toggleExpand.addEventListener('click', (e) => {
      e.stopPropagation();
      const isExpanded = card.classList.toggle('is-expanded');
      toggleExpand.setAttribute('aria-expanded', String(isExpanded));
      toggleExpand.textContent = isExpanded ? 'Less' : 'More';
      const rect = targetElement.isConnected ? targetElement.getBoundingClientRect() : targetRect;
      positionCard(card, rect, discordPopout);
    });
  }

  // Refresh profile data on demand from expanded view, bypassing client caches
  const refreshButton = card.querySelector('.refresh-button');
  if (refreshButton) {
    refreshButton.addEventListener('click', (e) => {
      e.stopPropagation();
      if (refreshButton.disabled) return;
      refreshButton.disabled = true;
      refreshButton.classList.add('is-loading');

      const login = userData.login;
      hoverProfiles.delete(login);
      failedLookups.delete(login);

      chrome.runtime.sendMessage(
        { action: 'fetchUserProfile', username: login, forceRefresh: true },
        (response) => {
          if (!card.isConnected) return;
          if (chrome.runtime.lastError || !response?.success || !response.data) {
            refreshButton.disabled = false;
            refreshButton.classList.remove('is-loading');
            return;
          }
          setCachedHoverProfile(login, response.data);
          showCard(response.data, targetElement, {
            fromHover,
            container,
            expanded: card.classList.contains('is-expanded'),
          });
        }
      );
    });
  }
  
  // Open intra in a new tab ourselves, so nothing on the page can swallow it
  card.querySelectorAll('.identity a, a.profile-link:not(.email-link)').forEach((link) => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (link.getAttribute('href') === '#') return;
      window.open(link.href, '_blank', 'noopener,noreferrer');
    });
  });

  // Prefer SW-proxied data URL (Discord CSP blocks cdn.intra.42.fr <img>)
  const imgElement = document.createElement('img');
  imgElement.alt = userData.login;
  imgElement.className = 'user-avatar';
  imgElement.referrerPolicy = 'no-referrer';


  function showInitialsFallback() {
    const placeholder = card.querySelector('.img-placeholder');
    if (placeholder) {
      const login = userData.login || '?';
      placeholder.textContent = login.slice(0, 2).toUpperCase();
      placeholder.classList.add('img-fallback-initials');
    }
  }

  // Initials show at once; the photo replaces them when it arrives. Discord's
  // CSP blocks cdn.intra.42.fr, so the service worker returns a data URL.
  function showAvatar(dataUrl) {
    imgElement.onload = () => {
      card.querySelector('.img-placeholder')?.replaceWith(imgElement);
      // The photo keeps its own shape, so the card's height has just changed
      if (card.isConnected) {
        positionCard(card, targetElement.isConnected ? targetElement.getBoundingClientRect() : targetRect, discordPopout);
      }
    };
    imgElement.src = dataUrl;
  }

  showInitialsFallback();
  if (userData.image_data_url) {
    showAvatar(userData.image_data_url);
  } else if (userData.possible_image_urls?.length) {
    chrome.runtime.sendMessage(
      { action: 'fetchAvatar', urls: userData.possible_image_urls },
      (response) => {
        if (chrome.runtime.lastError || !response?.dataUrl || !card.isConnected) return;
        userData.image_data_url = response.dataUrl;
        showAvatar(response.dataUrl);
      }
    );
  }
  
  // Start a periodic check to ensure our card is removed if Discord's card is gone.
  // Hover cards and standalone clicks have no Discord popout to track.
  if (!fromHover && discordPopout) {
    startVisibilityChecker();
  }
}

// Set up periodic check to make sure our card doesn't stay visible if Discord's card is gone
let visibilityCheckerId = null;

function startVisibilityChecker() {
  // Clear any existing checker
  clearVisibilityChecker();
  
  // Set up new checker
  visibilityCheckerId = setInterval(() => {
    if (cardVisible) {
      // Check if any Discord profile card is visible
      let discordCardVisible = false;
      for (const selector of DISCORD_PROFILE_CARD_SELECTORS) {
        if (document.querySelector(selector)) {
          discordCardVisible = true;
          break;
        }
      }
      
      // If Discord card is gone but ours is still visible, remove ours
      if (!discordCardVisible && !isPointerOnCard()) {
        debugLog('Periodic check: Discord card gone, removing our card');
        removeCard();
      }
    } else {
      // If our card is not visible, no need to keep checking
      clearVisibilityChecker();
    }
  }, 500); // Check every 500ms
}

function clearVisibilityChecker() {
  if (visibilityCheckerId) {
    clearInterval(visibilityCheckerId);
    visibilityCheckerId = null;
  }
}

// ---- Hover -----------------------------------------------------------------

const HOVER_SHOW_DELAY_MS = 200;
const HOVER_HIDE_DELAY_MS = 300;
const PROFILE_CACHE_TTL_MS = 5 * 60 * 1000;
const PROFILE_CACHE_MAX = 200;
const FAILED_LOOKUP_TTL_MS = 60000;
const HOVER_NAME_SELECTOR =
  '[class*="username"], [class*="nickname"], [class*="mention"]';

const failedLookups = new Map();
const hoverProfiles = new Map();
let hoveredName = null;
let hoverShowTimer = null;
let hoverHideTimer = null;
let hoverRequestId = 0;

if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
  chrome.storage.local
    .get('only1337Server')
    .then((result) => setOnly1337Server(result?.only1337Server))
    .catch(() => {});
}

if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.session) {
      hoverProfiles.clear();
      failedLookups.clear();
    }
    if (changes.only1337Server) {
      setOnly1337Server(changes.only1337Server.newValue);
    }
  });
}

function getCachedHoverProfile(login) {
  const entry = hoverProfiles.get(login);
  if (!entry) return null;
  if (Date.now() - entry.at >= PROFILE_CACHE_TTL_MS) {
    hoverProfiles.delete(login);
    return null;
  }
  return entry.data;
}

function setCachedHoverProfile(login, data) {
  hoverProfiles.delete(login);
  if (hoverProfiles.size >= PROFILE_CACHE_MAX) {
    hoverProfiles.delete(hoverProfiles.keys().next().value);
  }
  hoverProfiles.set(login, { at: Date.now(), data });
}

// Stricter than the click path, so passing the mouse over ordinary display
// names does not spend 42 API requests
function getHoverLogin(element) {
  const text = (element.textContent || '').trim();
  if (!text || text.length > 80) return null;

  const bracketLogin = findBracketLogin(text);
  if (bracketLogin) return bracketLogin;

  const plain = text.replace(/^@/, '');
  return isValid42Login(plain) ? plain : null;
}

function cancelPendingHover() {
  clearTimeout(hoverShowTimer);
  hoverRequestId += 1;
}

function cancelHide() {
  clearTimeout(hoverHideTimer);
}

function scheduleHide() {
  cancelHide();
  hoverHideTimer = setTimeout(() => {
    if (document.querySelector('.tooltip-42[data-hover]')) {
      removeCard();
    }
  }, HOVER_HIDE_DELAY_MS);
}

// Placeholder shown while loading, or the reason nothing could be loaded
function showStatusCard(login, element, errorMessage, { fromHover = true } = {}) {
  removeCard();

  const card = document.createElement('div');
  card.className = 'tooltip-42 card-style status-card';
  if (fromHover) {
    card.dataset.hover = 'true';
    card.addEventListener('mouseenter', cancelHide);
    card.addEventListener('mouseleave', scheduleHide);
  }
  card.setAttribute('role', 'status');
  card.innerHTML = `
    <div class="card-header">
      <div class="img-placeholder img-fallback-initials"></div>
      <div class="user-info">
        <strong></strong>
        <span class="login"></span>
      </div>
    </div>
    <div class="tooltip-details"></div>`;

  card.querySelector('.img-placeholder').textContent = login.slice(0, 2).toUpperCase();
  card.querySelector('strong').textContent = login;
  card.querySelector('.login').textContent = errorMessage
    ? 'Profile unavailable'
    : 'Loading profile…';

  const details = card.querySelector('.tooltip-details');
  if (errorMessage) {
    details.textContent = errorMessage;
  } else {
    details.innerHTML = '<div class="skeleton-line"></div>'.repeat(4);
  }

  document.body.appendChild(card);
  cardVisible = true;

  const target = element.getBoundingClientRect();
  const { width, height } = card.getBoundingClientRect();
  let left = target.right + 8;
  if (left + width > window.innerWidth - 10) {
    left = Math.max(10, target.left - width - 8);
  }
  const centered = target.top + target.height / 2 - height / 2;
  const top = Math.max(10, Math.min(centered, window.innerHeight - height - 10));
  card.style.position = 'fixed';
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

function requestHoverCard(login, element) {
  if (!isAllowedServer()) return;
  // Never replace a card that was opened by a click
  if (document.querySelector('.tooltip-42:not([data-hover])')) return;
  cancelHide();

  const cached = getCachedHoverProfile(login);
  if (cached) {
    showCard(cached, element, { fromHover: true });
    return;
  }

  const failure = failedLookups.get(login);
  if (failure) {
    if (Date.now() - failure.at < FAILED_LOOKUP_TTL_MS) {
      showStatusCard(login, element, failure.message);
      return;
    }
    failedLookups.delete(login);
  }

  showStatusCard(login, element);
  const requestId = ++hoverRequestId;
  chrome.runtime.sendMessage(
    { action: 'fetchUserProfile', username: login },
    (response) => {
      const error =
        chrome.runtime.lastError?.message ||
        (response?.success && response.data ? null : response?.error || 'No response');

      if (error) {
        console.log(`1337 Discord Profile Hover: ${error}`);
        // A login prompt is not remembered, so hovering works right after login
        if (response?.code !== 'login_required') {
          if (failedLookups.size >= PROFILE_CACHE_MAX) {
            failedLookups.delete(failedLookups.keys().next().value);
          }
          failedLookups.set(login, { at: Date.now(), message: error });
        }
      } else {
        setCachedHoverProfile(login, response.data);
      }

      // The mouse may have moved on while the profile was loading
      const stillWanted = document.querySelector('.tooltip-42.status-card');
      if (requestId !== hoverRequestId || !stillWanted || !element.isConnected) return;

      if (error) {
        showStatusCard(login, element, error);
      } else {
        showCard(response.data, element, { fromHover: true });
      }
    }
  );
}

document.addEventListener('mouseover', (event) => {
  if (isExtensionPage()) return;
  if (!isAllowedServer()) {
    if (hoveredName) {
      hoveredName = null;
      cancelPendingHover();
    }
    if (cardVisible) removeCard();
    return;
  }
  if (!(event.target instanceof Element)) return;
  if (event.target.closest('.tooltip-42')) return;

  const element = event.target.closest(HOVER_NAME_SELECTOR);
  if (hoveredName && hoveredName.contains(event.target)) return;

  if (hoveredName) {
    hoveredName = null;
    cancelPendingHover();
    scheduleHide();
  }

  if (!element) return;
  const login = getHoverLogin(element);
  if (!login) return;

  hoveredName = element;
  hoverShowTimer = setTimeout(
    () => requestHoverCard(login, element),
    HOVER_SHOW_DELAY_MS
  );
});

document.addEventListener('mouseout', (event) => {
  if (!hoveredName || hoveredName.contains(event.relatedTarget)) return;

  hoveredName = null;
  if (event.relatedTarget?.closest?.('.tooltip-42')) {
    clearTimeout(hoverShowTimer);
    return;
  }
  cancelPendingHover();
  scheduleHide();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    cancelPendingHover();
    removeCard();
  }
});
