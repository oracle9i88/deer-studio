/**
 * Single-user BFF access. Deer Studio has no accounts: one access token protects a BFF.
 *
 * The offline BFF (no live H3 gateway) accepts this well-known token so local development works
 * out of the box. A BFF connected to a real gateway refuses to start with it and requires its
 * own token of at least `MIN_ACCESS_TOKEN_LENGTH` characters (`DEER_BFF_ACCESS_TOKEN`).
 */
export const LOCAL_DEV_ACCESS_TOKEN = "deer-local-dev";

export const MIN_ACCESS_TOKEN_LENGTH = 16;
