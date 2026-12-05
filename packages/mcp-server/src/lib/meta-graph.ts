// The one place the Meta Graph API version lives.
//
// Graph versions are retired on a fixed schedule (see the "Available Graph API Versions" table in Meta's
// Graph API changelog). A hard-coded version scattered across files is how v21.0 came within weeks of its
// end date unnoticed — bump it here, and every Facebook / Instagram call, OAuth dialog and token check follows.
// Threads (graph.threads.net/v1.0) has its own version line and does not use this.

export const GRAPH_VERSION = 'v27.0';

/** Graph API on graph.facebook.com — Pages, Facebook-Login Instagram tokens (EAA…), OAuth, debug_token. */
export const FACEBOOK_GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;

/** Instagram API with Instagram Login (IGAA… tokens). */
export const INSTAGRAM_GRAPH = `https://graph.instagram.com/${GRAPH_VERSION}`;

/** Facebook Login OAuth dialog. */
export const FACEBOOK_OAUTH_DIALOG = `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`;
