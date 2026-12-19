# PACTERRA REST API (v1)

Base path `/api/v1`. JSON in/out. Sessions via httpOnly cookie; machine routes accept `Authorization: Bearer pt_…` (see Network console). Every response is `{ data, requestId }` or `{ error: { code, message, details, requestId } }`.

## Error codes
`VALIDATION_ERROR` · `UNAUTHENTICATED` · `FORBIDDEN` · `TENANT_ISOLATION` · `NOT_FOUND` · `CONFLICT` · `STATE_TRANSITION_INVALID` · `POLICY_DENIED` · `SETTLEMENT_INELIGIBLE` · `INSUFFICIENT_FUNDS` · `RATE_LIMITED` · `INTEGRATION_UNAVAILABLE` · `IDEMPOTENCY_REPLAY` · `INTERNAL`

## Authentication
| Method | Path | Description |
| --- | --- | --- |
| POST | `/auth/signup` | `{email, password≥10, name, orgName, orgKind, country}` → sets session cookie |
| POST | `/auth/signin` | `{email, password}` → sets session cookie |
| POST | `/auth/signout` | clears session |
| POST | `/auth/switch-org` | `{orgId}` — membership required |
| GET | `/me` | user, active org, memberships, role |

## Organization & governance
| GET | `/organization` | workspace overview, members, policies, pending approvals, audit-chain status |
| GET | `/organization?view=audit` | audit trail (150 entries, hash-chained) |
| POST | `/organization` | `{action:"invite", email, role, title}` |
| GET | `/approvals` | approval inbox |
| POST | `/approvals` | `{approvalId, decision: APPROVED\|REJECTED, note}` — human roles only |

## Commerce
| GET | `/procurement` | requests + quotes (buyer) or open marketplace (supplier) |
| POST | `/procurement` | `create_request` · `submit_quote` · `award` · `decide_quote` · `clone_request` · `cancel_request` · `counter_quote` · `respond_negotiation` |
| GET | `/procurement/compare/{requestId}` | comparative analysis + methodology |
| GET | `/procurement/negotiations/{quoteId}` | negotiation thread (both parties only; rounds alternate sides) |

## Agreements
| GET | `/agreements` · `/agreements?id=` | list / detail |
| POST | `/agreements` | create with obligations + evidence requirements (allocations must sum to total; DAG cycle-checked) |
| PATCH | `/agreements/{id}` | amend (unfunded only) |
| POST | `/agreements/{id}/submit` | → PENDING_ACCEPTANCE |
| POST | `/agreements/{id}/accept` | participant acceptance (both → ACTIVE) |
| POST | `/agreements/{id}/dispute` | `{obligationId, reason, detail}` — scoped hold |
| GET | `/agreements/{id}` | detail + activity events + bundles |

## Evidence
| GET | `/evidence` | bundles visible to the org |
| POST | `/evidence` | `submit_bundle` (items may include `document: {filename, mime, base64}` ≤512KB) · `review` · `challenge` · `resolve_challenge` · `correct` |
| GET | `/evidence/integrity/{id}` | hash validity + issuer signature verification + stored-document byte re-hash |
| GET | `/evidence/{id}/document` | expiring download URL (participants only) |
| GET | `/documents/download?key&exp&sig` | capability-authenticated document download (local store serves bytes; S3 redirects to a presigned URL) |

## Settlement
| GET | `/settlement` | escrow accounts |
| GET | `/settlement?view=instructions` · `view=receipts` | instructions / receipts |
| POST | `/settlement/escrow` | `{agreementId}` → provision escrow account |
| POST | `/settlement/fund` | `{agreementId}` → funding instruction (fee disclosed) |
| POST | `/settlement/execute-fund` | `{agreementId}` → REAL Stellar payment after approved FUNDING authorization |
| POST | `/settlement/eligibility` | `{obligationId}` → 6-check deterministic scorecard |
| POST | `/settlement/authorize-release` | `{obligationId}` → eligibility gate + RELEASE approval |
| POST | `/settlement/execute-release` | `{instructionId}` → REAL Stellar payment (idempotent) |
| POST | `/settlement/refund` | `{agreementId, obligationId?}` → authorized refund |
| POST | `/settlement/reconcile` | `{escrowAddress, agreementId}` → match internal ↔ Horizon |

## Disputes
| GET | `/disputes` | list |
| POST | `/disputes/open` · `/assign` · `/resolve` | workflows |

## AgentOS
| GET | `/agents` · `/agents?view=executions` | agents / execution log |
| POST | `/agents` | register with policy |
| GET | `/agents/{id}` | agent + policy + spend |
| PATCH | `/agents/{id}` | update policy (human roles only) |
| DELETE | `/agents/{id}` | revoke |
| POST | `/agents/{id}` | policy simulator — evaluates WITHOUT executing; decision recorded |

## Treasury
| GET | `/treasury` | on-chain balances + projection + exposure (labeled) |
| GET | `/treasury?view=forecast&days=30` · `view=reconciliation` · `view=scheduled` | |
| POST | `/treasury` | `{action:"provision", label}` → friendbot-funded testnet account |
| POST | `/treasury/schedule` | scheduled payment (feeds forecast) |

## Network
| GET | `/network` | adapters, webhooks, credentials, registry |
| POST | `/network` | `probe` · `create_credential` · `create_webhook` · `dispatch` · `revoke_credential` · `test_webhook` |

## Intelligence
| GET | `/intelligence` | indicators (with source/freshness/methodology), disputes, agent stats, exposure |
| GET | `/intelligence?view=suppliers` · `view=anomalies` · `view=timeline` | |

## Public
| GET | `/public/health` | status, network, executor, fee, integrations, latest ledger |
| GET | `/public/suppliers` | supplier directory |

## Webhook signature verification (receivers)
```
X-PACTERRA-Signature: t=<unix_ts>,v1=<hex_hmac>
v1 = HMAC_SHA256(secret, "<ts>.<raw_body>")
```
Verify with your endpoint secret (shown once at registration). Reject if `t` is stale (recommend ±5 minutes).

## Session 2 additions (2026-12-15)

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/v1/search?q=` | Tenant-scoped global search (agreements, RFQs, suppliers, agents, evidence, instructions) |
| GET | `/api/v1/notifications` | Derived notification feed + unread count |
| POST | `/api/v1/notifications` | `{action:"mark_all_read"}` — persists read boundary |
| GET | `/api/v1/events/stream` | SSE live domain events (cursor-based, 15s heartbeat) |
| GET | `/api/v1/export/{entity}` | CSV: agreements, obligations, ledger, receipts, audit, agents, quotes, scheduled |
| GET | `/api/v1/catalog?scope=mine\|market` | Supplier catalog / verified-supplier marketplace |
| POST | `/api/v1/catalog` | `{action:"create", ...}` — catalog item (supplier orgs) |
| PATCH | `/api/v1/catalog` | `{id, active}` — toggle item |
| POST | `/api/v1/procurement` | new actions: `decide_quote`, `clone_request`, `cancel_request`; `GET ?view=stats` |
| POST | `/api/v1/treasury` | new action: `schedule_payment`; `GET ?view=scheduled\|accounts`; `DELETE ?id=` cancels |
| PUT | `/api/v1/agents/{id}` | `{action:"suspend"\|"resume"}` — agent kill-switch |
| POST | `/api/v1/organization` | new actions: `update_org`, `revoke_sessions`, `verify_audit_chain`; `GET ?view=audit\|sessions` supports filters |
