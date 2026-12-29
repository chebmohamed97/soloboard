import { expect, test } from 'bun:test';
import { canInstall, placeOf, startsEmpty } from './place';

const apple = 'AppleWebKit/605.1.15 (KHTML, like Gecko)', chromium = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0';
const iPhone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', android = 'Mozilla/5.0 (Linux; Android 10; K)';

// The browser, its touch points, and what is expected: where it is, whether it can install, and whether the app starts empty.
const cases: [string, number, string, string, boolean, boolean][] = [
  [`${iPhone} ${apple} Version/26.0 Mobile/15E148 Safari/604.1`, 5, 'iPhone', 'Safari', true, true],
  [`${iPhone} ${apple} CriOS/150.0.0.0 Mobile/15E148 Safari/604.1`, 5, 'iPhone', 'Chrome', true, true],
  [`${iPhone} ${apple} Version/26.0 EdgiOS/150.0.0.0 Mobile/15E148 Safari/605.1.15`, 5, 'iPhone', 'Edge', true, true],
  [`${iPhone} ${apple} FxiOS/150.0 Mobile/15E148 Safari/605.1.15`, 5, 'iPhone', 'Firefox', true, true],
  [`${mac} ${apple} Version/26.0 Safari/605.1.15`, 5, 'iPad', 'Safari', true, true],
  [`${mac} ${apple} CriOS/150 Version/11.1.1 Safari/605.1.15`, 5, 'iPad', 'Chrome', true, true],
  [`${mac} ${apple} Version/26.0 Safari/605.1.15`, 0, 'Mac', 'Safari', true, true],
  [`${mac} ${chromium} Safari/537.36`, 0, 'Mac', 'Chrome', true, false],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:150.0) Gecko/20100101 Firefox/150.0', 0, 'Mac', 'Firefox', false, true],
  [`${windows} ${chromium} Safari/537.36 Edg/150.0.0.0`, 10, 'Windows', 'Edge', true, false],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:150.0) Gecko/20100101 Firefox/150.0', 0, 'Windows', 'Firefox', true, false],
  ['Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0', 0, 'computer', 'Firefox', false, true],
  [`${windows} ${chromium} Safari/537.36 OPR/130.0.0.0`, 0, 'Windows', 'other', false, true],
  [`${android} ${chromium} Mobile Safari/537.36`, 5, 'Android', 'Chrome', true, false],
  [`${android} ${chromium} Mobile Safari/537.36 EdgA/150.0.0.0`, 5, 'Android', 'Edge', true, false],
  ['Mozilla/5.0 (Android 16; Mobile; rv:150.0) Gecko/150.0 Firefox/150.0', 5, 'Android', 'Firefox', true, false],
  [`${android} AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`, 5, 'Android', 'other', true, false],
];
for (const [userAgent, maxTouchPoints, device, browser, can, empty] of cases) test(`${browser} on ${device}`, () => {
  const place = placeOf({ userAgent, maxTouchPoints });
  expect(place).toEqual({ device, browser });
  expect(canInstall(place)).toBe(can);
  expect(startsEmpty(place)).toBe(empty);
});
