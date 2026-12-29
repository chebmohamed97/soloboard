// Which browser and device this is, because each installs the app in its own way.
type Device = 'iPhone' | 'iPad' | 'Mac' | 'Windows' | 'Android' | 'computer';
type Browser = 'Safari' | 'Chrome' | 'Edge' | 'Firefox' | 'other';
export type Place = { device: Device; browser: Browser };

export function placeOf({ userAgent: agent, maxTouchPoints }: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>): Place {
  // An iPad says that it is a Mac, but no Mac has a touch screen.
  const device = /iPhone|iPod/.test(agent) ? 'iPhone' : /iPad/.test(agent) || /Macintosh/.test(agent) && maxTouchPoints > 1 ? 'iPad'
    : /Android/.test(agent) ? 'Android' : /Macintosh/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : 'computer';
  // Most browsers also name Chrome or Safari, so those come last.
  const browser = /Edg(iOS|A)?\//.test(agent) ? 'Edge' : /(FxiOS|Firefox)\//.test(agent) ? 'Firefox'
    : /(OPR|OPT|OPiOS|SamsungBrowser|YaBrowser|DuckDuckGo|Ddg|GSA)\//.test(agent) ? 'other'
    : /(CriOS|Chrome)\//.test(agent) ? 'Chrome' : /Version\/.*Safari\//.test(agent) ? 'Safari' : 'other';
  return { device, browser };
}

export const isAppleMobile = ({ device }: Place) => device === 'iPhone' || device === 'iPad';
// Without an offer from the browser. Firefox can do it on Android and Windows only.
export const canInstall = (place: Place) => isAppleMobile(place) || place.device === 'Android' || place.browser === 'Chrome' || place.browser === 'Edge'
  || place.device === 'Mac' && place.browser === 'Safari' || place.device === 'Windows' && place.browser === 'Firefox';
// Apple gives an installed app its own storage. Everywhere else it has the storage of the browser that installed it.
export const startsEmpty = (place: Place) => isAppleMobile(place) || place.browser === 'Safari' || !canInstall(place);
