export interface SecretProvider {
  // References must come from trusted server configuration, not requests.
  get(reference: string): Promise<string>;
}

export class LocalEnvironmentSecretProvider implements SecretProvider {
  constructor(
    environment: "development" | "test" | "production",
    private readonly values: Readonly<NodeJS.ProcessEnv>,
  ) {
    if (environment === "production") throw new Error("Local secret provider unavailable in production");
  }

  async get(reference: string): Promise<string> {
    const match = /^local:([A-Z][A-Z0-9_]*)$/.exec(reference);
    const value = match && this.values[match[1]];
    if (!value) throw new Error("Secret unavailable");
    return value;
  }
}

export interface EmailProvider {
  send(message: { to: string; subject: string; text: string }): Promise<void>;
}

export class DisabledEmailProvider implements EmailProvider {
  async send(): Promise<void> {
    throw new Error("Email delivery is not configured");
  }
}
