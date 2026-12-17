/**
 * Read-only GraphQL client for Buffer's public API (`https://api.buffer.com`).
 * Parses GraphQL `errors` arrays even on HTTP 200 responses and normalizes failures
 * into structured `BufferError` categories without leaking API keys.
 */

const BUFFER_GRAPHQL_ENDPOINT = "https://api.buffer.com";
const DEFAULT_TIMEOUT_MS = 15_000;

export type BufferErrorKind =
  | "unauthorized"
  | "rate_limited"
  | "not_found"
  | "unavailable";

export class BufferError extends Error {
  readonly kind: BufferErrorKind;

  constructor(kind: BufferErrorKind, message: string) {
    super(message);
    this.name = "BufferError";
    this.kind = kind;
  }
}

export interface BufferOrganization {
  id: string;
  name: string;
}

export interface BufferChannel {
  id: string;
  name: string;
  displayName: string | null;
  service: string;
  avatar: string | null;
  isDisconnected: boolean;
}

export interface BufferPost {
  id: string;
  channelId: string;
  text: string;
  status: string;
  dueAt: string | null;
  sentAt: string | null;
  externalLink: string | null;
  assets: Array<{ thumbnail: string | null }>;
}

const POST_FIELDS = `id channelId text status dueAt sentAt externalLink assets { thumbnail }`;

export class BufferGraphqlClient {
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options?: {
    endpoint?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }) {
    this.endpoint = options?.endpoint || BUFFER_GRAPHQL_ENDPOINT;
    this.fetchImpl = options?.fetchImpl || fetch;
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async organizations(apiKey: string): Promise<BufferOrganization[]> {
    const data = await this.query<{
      account: { organizations: BufferOrganization[] };
    }>(apiKey, `query { account { organizations { id name } } }`);
    return Array.isArray(data.account?.organizations)
      ? data.account.organizations
      : [];
  }

  async channels(
    apiKey: string,
    organizationId: string
  ): Promise<BufferChannel[]> {
    const data = await this.query<{ channels: BufferChannel[] }>(
      apiKey,
      `query Channels($organizationId: OrganizationId!) {
        channels(input: { organizationId: $organizationId }) { id name displayName service avatar isDisconnected }
      }`,
      { organizationId }
    );
    return Array.isArray(data.channels) ? data.channels : [];
  }

  async posts(
    apiKey: string,
    organizationId: string,
    filter: { status: string[]; channelIds: string[] },
    first = 50
  ): Promise<BufferPost[]> {
    if (filter.channelIds.length === 0) return [];
    const scheduled = filter.status.includes("scheduled");
    const data = await this.query<{
      posts: { edges: Array<{ node: BufferPost }> | null } | null;
    }>(
      apiKey,
      `query Posts($input: PostsInput!, $first: Int) {
        posts(input: $input, first: $first) { edges { node { ${POST_FIELDS} } } }
      }`,
      {
        first: Math.min(Math.max(Math.trunc(first), 1), 100),
        input: {
          organizationId,
          filter: { status: filter.status, channelIds: filter.channelIds },
          sort: [
            {
              field: scheduled ? "dueAt" : "createdAt",
              direction: scheduled ? "asc" : "desc",
            },
          ],
        },
      }
    );
    return (data.posts?.edges ?? []).map((edge) => edge.node);
  }

  async post(apiKey: string, id: string): Promise<BufferPost | null> {
    try {
      const data = await this.query<{ post: BufferPost | null }>(
        apiKey,
        `query Post($id: PostId!) { post(input: { id: $id }) { ${POST_FIELDS} } }`,
        { id }
      );
      return data.post ?? null;
    } catch (error) {
      if (error instanceof BufferError && error.kind === "not_found") {
        return null;
      }
      throw error;
    }
  }

  private async query<T>(
    apiKey: string,
    query: string,
    variables?: Record<string, unknown>
  ): Promise<T> {
    const trimmedKey = typeof apiKey === "string" ? apiKey.trim() : "";
    if (!trimmedKey) {
      throw new BufferError("unauthorized", "Buffer API key is missing.");
    }

    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${trimmedKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new BufferError(
        "unavailable",
        `Buffer request failed: ${error instanceof Error ? error.message : "Network error"}`
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new BufferError("unauthorized", "Buffer rejected the API key.");
    }
    if (response.status === 429) {
      throw new BufferError("rate_limited", "Buffer rate limit reached.");
    }
    if (!response.ok) {
      throw new BufferError(
        "unavailable",
        `Buffer answered HTTP ${response.status}.`
      );
    }

    const body = (await response.json().catch(() => ({}))) as {
      data?: T;
      errors?: Array<{ message?: string; extensions?: { code?: string } }>;
    };

    const [firstError] = body.errors ?? [];
    if (firstError) {
      const code = firstError.extensions?.code;
      const kind: BufferErrorKind =
        code === "UNAUTHORIZED" || code === "FORBIDDEN"
          ? "unauthorized"
          : code === "RATE_LIMIT_EXCEEDED"
            ? "rate_limited"
            : code === "NOT_FOUND"
              ? "not_found"
              : "unavailable";
      throw new BufferError(
        kind,
        firstError.message || "Buffer GraphQL query failed."
      );
    }

    if (!body.data) {
      throw new BufferError("unavailable", "Buffer returned no data.");
    }

    return body.data;
  }
}
