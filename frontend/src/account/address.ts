// True on the page load that comes back from the sign-in page.
export const returningFromSignIn = () => /[#&?](code|error)=/.test(window.location.href) && /[#&?]state=/.test(window.location.href);
