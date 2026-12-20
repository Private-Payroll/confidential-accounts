/** A service answer in a form this page does not read, refused before anything is taken from it. */
export class ServiceAnswerUnread extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ServiceAnswerUnread';
  }
}
