// An error whose message is safe and useful to show on the desk.
export class Oops extends Error { constructor(status, message) { super(message); this.status = status } }
