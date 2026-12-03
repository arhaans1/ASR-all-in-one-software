/** The cookie that remembers who joined a webinar on this device (their signed registration). */
export const joinCookieName = (webinarId: string) => `wj_${webinarId.replace(/[^0-9a-f]/gi, "").slice(0, 32)}`;
