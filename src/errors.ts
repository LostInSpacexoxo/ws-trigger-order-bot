// Only messages created by the bot are suitable for the CLI. SDK exceptions may contain signed requests.
export class BotError extends Error {}
