import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { Nav } from '../../components/Nav'
import { Footer } from '../../components/Footer'
import { GET as stellarToml } from '../api/stellar-toml/route'

export const dynamic = 'force-dynamic'

const title = 'lolipay anchor — SEP-24 integration for wallet developers'
const description =
  "What lolipay's Stellar anchor publishes, what your wallet must support to complete a deposit and a withdrawal, and how to read the transaction record. Written for wallet engineers."

export const metadata: Metadata = {
  title,
  description,
  openGraph: {
    title,
    description,
    url: '/anchor',
    siteName: 'lolipay',
    type: 'website',
  },
}

const TOML_URL = 'https://lolipay.app/.well-known/stellar.toml'

const UNPUBLISHED = '—'

const MONO =
  'rounded-[6px] border border-lp-line bg-lp-raise px-1.5 py-0.5 font-geist-mono text-[12.5px] text-lp-ink'

async function servedToml(): Promise<string> {
  const response = await stellarToml()
  return response.status === 200 ? response.text() : ''
}

function declared(toml: string, key: string): string {
  const match = new RegExp(`^${key}=("?)(.*?)\\1$`, 'm').exec(toml)
  return match ? match[2] : UNPUBLISHED
}

function Band({ children }: { children: ReactNode }) {
  return (
    <section className="border-y border-lp-line bg-lp-raise">
      <div className="mx-auto max-w-[860px] px-7 py-16">{children}</div>
    </section>
  )
}

function Plain({ children }: { children: ReactNode }) {
  return (
    <section>
      <div className="mx-auto max-w-[860px] px-7 py-16">{children}</div>
    </section>
  )
}

function H2({ children }: { children: string }) {
  return (
    <h2 className="font-geist text-[clamp(25px,3.4vw,34px)] font-bold tracking-[-.03em]">{children}</h2>
  )
}

function H3({ children }: { children: string }) {
  return <h3 className="mt-10 font-geist text-[17.5px] font-bold tracking-[-.01em]">{children}</h3>
}

function P({ children }: { children: ReactNode }) {
  return <p className="mt-4 text-[13.5px] leading-[1.7] text-lp-ink-soft">{children}</p>
}

function Points({ items }: { items: string[] }) {
  return (
    <ul className="mt-4 flex flex-col gap-2.5 pl-0">
      {items.map((item) => (
        <li
          key={item}
          className="relative pl-5 text-[13.5px] leading-[1.65] text-lp-ink-soft before:absolute before:left-1 before:top-[9px] before:h-1 before:w-1 before:rounded-full before:bg-lp-accent"
        >
          {item}
        </li>
      ))}
    </ul>
  )
}

function Terminal({ lines }: { lines: string[] }) {
  return (
    <pre className="mt-4 overflow-x-auto rounded-[14px] border border-lp-line bg-lp-raise px-4 py-3.5 font-geist-mono text-[12.5px] leading-[1.75] text-lp-ink">
      {lines.join('\n')}
    </pre>
  )
}

function FieldList({
  id,
  caption,
  columns,
  rows,
}: {
  id: string
  caption: string
  columns: [string, string]
  rows: { term: string; detail: ReactNode }[]
}) {
  return (
    <div className="mt-8 overflow-hidden rounded-[20px] border border-lp-line bg-lp-surface">
      <div id={id} className="border-b border-lp-line bg-lp-raise px-5 py-3.5 font-geist text-[15px] font-bold">
        {caption}
      </div>
      <div className="hidden border-b border-lp-line px-5 py-2.5 font-geist-mono text-[11px] uppercase tracking-[.08em] text-lp-muted min-[720px]:grid min-[720px]:grid-cols-[14rem_1fr] min-[720px]:gap-5">
        <span>{columns[0]}</span>
        <span>{columns[1]}</span>
      </div>
      <dl className="m-0" aria-labelledby={id}>
        {rows.map((row) => (
          <div
            key={row.term}
            className="border-b border-lp-line px-5 py-4 last:border-b-0 min-[720px]:grid min-[720px]:grid-cols-[14rem_1fr] min-[720px]:gap-5"
          >
            <dt className="break-words font-geist-mono text-[13px] font-medium text-lp-accent-ink">
              {row.term}
            </dt>
            <dd className="m-0 mt-1.5 text-[13.5px] leading-[1.6] text-lp-ink-soft min-[720px]:mt-0">
              {row.detail}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

export default async function AnchorPage() {
  const toml = await servedToml()
  const passphrase = declared(toml, 'NETWORK_PASSPHRASE')
  const status = declared(toml, 'status')
  const anchored = declared(toml, 'is_asset_anchored')

  return (
    <div className="relative min-h-screen overflow-x-hidden">
      <Nav />

      <header className="mx-auto max-w-[860px] px-7 pb-8 pt-14">
        <h1 className="font-geist text-[clamp(28px,4.4vw,42px)] font-bold tracking-[-.03em]">{title}</h1>
        <p className="mt-5 text-[15px] leading-[1.65] text-lp-ink-soft">{description}</p>
      </header>

      <Plain>
        <H2>The anchor, and the one document that describes it</H2>
        <P>
          {
            "lolipay is a peer-to-peer on and off ramp between Indonesian rupiah and USDC on Stellar. A person sends rupiah and receives USDC, or sends USDC and receives rupiah. The counterparty on the rupiah side is another person, a liquidity provider with their own collateral at stake, rather than a house account. There is no pooled anchor balance: each trade locks USDC in its own Soroban escrow, and that escrow's payout destinations are fixed when the trade is created. lolipay does hold keys that can act on a trade already in flight; what they can and cannot reach in that escrow is below."
          }
        </P>
        <P>Four SEPs carry the integration.</P>
        <Points
          items={[
            'SEP-1 Stellar Info File',
            'SEP-10 Stellar Web Authentication',
            'SEP-12 KYC API',
            'SEP-24 Hosted Deposit and Withdrawal',
          ]}
        />
        <P>One URL is enough to start:</P>
        <a
          href={TOML_URL}
          className="mt-4 block break-words rounded-[14px] border border-lp-line bg-lp-raise px-4 py-3.5 font-geist-mono text-[12.5px] leading-[1.6] text-lp-accent-ink no-underline"
        >
          {TOML_URL}
        </a>
        <P>
          Read the endpoints from that document rather than from this page. The toml is the authority for the
          network and the asset; read both from it.
        </P>
        <FieldList
          id="toml-publishes"
          caption="What stellar.toml publishes"
          columns={['Field', 'What it tells your wallet']}
          rows={[
            {
              term: 'NETWORK_PASSPHRASE',
              detail: (
                <>
                  {'The Stellar network this anchor operates on. It publishes the network passphrase, '}
                  <code className={MONO}>{passphrase}</code>
                  {'. Sign every challenge and every Soroban call against the passphrase you read here.'}
                </>
              ),
            },
            {
              term: 'SIGNING_KEY',
              detail:
                "The account that sources and signs the SEP-10 challenge. Check it against the challenge transaction's own source account before you sign.",
            },
            {
              term: 'WEB_AUTH_ENDPOINT',
              detail: 'Where SEP-10 lives. GET it for a challenge; POST the signed challenge back for a token.',
            },
            { term: 'KYC_SERVER', detail: 'Where SEP-12 lives: GET, PUT and DELETE on /customer.' },
            {
              term: 'TRANSFER_SERVER_SEP0024',
              detail:
                'Where SEP-24 lives: /info, /transactions/deposit/interactive, /transactions/withdraw/interactive, /transactions and /transaction.',
            },
            {
              term: '[[CURRENCIES]] code and issuer',
              detail:
                'The asset to put in your list. The issuer published here issues the asset on the network published above; read it from the document rather than reusing an issuer you hold for another network.',
            },
            {
              term: '[[CURRENCIES]] status',
              detail: (
                <>
                  {"The asset's standing as this document declares it: "}
                  <code className={MONO}>{status}</code>
                  {'.'}
                </>
              ),
            },
            {
              term: 'is_asset_anchored',
              detail: (
                <>
                  {'Whether the asset is backed by an off-chain reserve. This document declares '}
                  <code className={MONO}>{anchored}</code>
                  {'.'}
                </>
              ),
            },
          ]}
        />
      </Plain>

      <Plain>
        <H2>{"What lolipay holds a key for in a trade's escrow, and what no key can reach there"}</H2>
        <P>
          {
            "lolipay holds three keys that can act on a trade already running, and the contract forces them to be three different accounts: an administrator, a dispute resolver, and a fiat attestor. What none of them can do is change where the money goes in it. Every payout an escrow can make names one of four accounts fixed when the trade was created - the account receiving the USDC, the account that provided it, the provider's fee wallet and the platform's fee wallet - and the contract never writes those four again. It also refuses, after it is initialised, to change the USDC asset, the platform fee wallet, or the attestor itself. A key can decide which of a trade's own outcomes happens; none can add a destination to it."
          }
        </P>
        <P>
          {
            "The attestor records that the rupiah arrived on a deposit. That is a step that moves a deposit past Funded on the attestor's signature alone, and it is also a required second signature when a dispute raised on a funded deposit is resolved, with one exception below. The resolver decides a dispute, and the decision is one of two values, release or refund. A release sends the USDC to the account receiving it, less the two fee amounts the trade already names; a refund returns all of it to the account that provided it. Neither can name an address the trade does not already hold. The administrator sets the fee and the dispute window, pauses the contract, and can appoint a different resolver. It also reaches the money once the resolver's own window has passed, by resolving a dispute. On a trade disputed while it was Funded it can refund alone; a release there needs the attestor's signature too, from whoever calls it. On a trade disputed at FiatPaid it can do either. So can the resolver, and the resolver has no window to wait for and the standing to raise that dispute itself. On both of those routes - the administrator's lone refund of a dispute raised at Funded, and the resolution of one raised at FiatPaid - a single privileged lolipay key moves an escrow with no other signature on it. What neither of them gains by it is a destination. What the choice does decide is whether lolipay is paid: a release pays the platform fee to lolipay's own wallet, a refund pays it nothing. Which side that puts lolipay on reverses with the direction - the paid outcome sends the USDC to the person on a deposit, and to the liquidity provider on a withdrawal - and a funded withdrawal cannot be disputed at all."
          }
        </P>
        <P>
          {
            "Two separate switches are called a pause here, and neither one reads the other. One is a row in lolipay's own database: while it is set the coordinator refuses to quote a rate and refuses to open an order, and the interactive page tells the person so in words. The other is a flag inside the escrow contract, set by the administrator's key on the chain, and it is the one every paragraph below describes. Read that one from get_config rather than inferring it from what the interactive page said. It refuses create_trade, so while it is set no new escrow opens; what it does to a trade already running belongs to each call, and every call below says whether a pause refuses it. One identity to carry into those lists: the contract refuses to create a trade whose confirmer is not the account that provided the USDC, so on every trade that exists those two are one address. Which party holds it reverses with the direction - the liquidity provider on a deposit, the person on a withdrawal - so the lists below name that account in full rather than shortening it to the provider."
          }
        </P>
        <H3>Funded: what moves a trade, and what a pause refuses</H3>
        <P>
          {
            "At Funded the escrow accepts the calls in this paragraph and refuses every other call it has that acts on a trade. The contract reads a trade's direction only at this status: no call that acts on a trade past Funded branches on it. What direction still decides is which states are reachable at all - only a deposit can be disputed while it is Funded, so only a deposit can reach Disputed with the attestor's signature required. The account receiving the USDC may record the transfer, no later than the pay deadline on a deposit and the confirm deadline on a withdrawal, and a pause does not stop it; that is what the contract accepts from them, not something a lolipay screen offers a depositor. The attestor may record the same transfer on a deposit and on no withdrawal, and its last valid moment is the confirm deadline or an hour past the pay deadline, whichever falls first; a pause refuses it. An early release sends the USDC to the account receiving it, less the two fee amounts the trade already names, on a deposit and on no withdrawal, no later than that same moment, on the attestor's signature together with that of the account that provided the USDC; a pause refuses it, and it also refuses any account the administrator has not named on the early-release allowlist that get_config returns, so read that list before you treat the route as open. The refund returns the USDC to that same account, takes no signature from anyone, and its first valid moment is the one after that same moment on a deposit, or the one after the confirm deadline on a withdrawal; a pause does not stop it. A cancel returns the USDC to that account with no deadline on it and both parties' signatures on it; a pause does not stop it. A dispute may be raised only by the resolver, no later than the dispute deadline, and on a withdrawal by nobody at all, the resolver included; a pause refuses it."
          }
        </P>
        <P>
          {
            "The attestor's deadline, the early release's, and the refund's opening are one expression read in three places, so the boundary between them is exact rather than approximate: the attestor and the early release may still act at that moment, and the refund may not act until the one after it. No moment has the attestor's route and the refund both open. On a withdrawal there is no attestor's route at all; there the account receiving the USDC may record the transfer through the confirm deadline, and the refund's first valid moment is the one after it."
          }
        </P>
        <P>
          {
            "The refunded status on this anchor does not say the rupiah never arrived, and there is more than one way it gets there. A deposit whose rupiah was sent but never recorded on the chain can end with the USDC back with the liquidity provider through the refund, which takes no signature at all, so the caller can be anyone, the person and the provider included. A deposit whose rupiah was recorded can end the same way through a dispute at FiatPaid resolved as a refund, and one lolipay key can do that alone. On both of those routes the person can have sent the rupiah and received no USDC. Do not compose your own copy for this status: render message, in full."
          }
        </P>
        <H3>{"FiatPaid: one signature, or a dispute, and no clock on either"}</H3>
        <P>
          {
            "At FiatPaid the escrow accepts two calls - a release by the account that provided the USDC, and a dispute - and refuses every other call it has that acts on a trade. That account releases, and the USDC goes to the account receiving it, less the two fee amounts the trade already names, on that one signature, with no deadline on the call and no pause stopping it. A dispute may be raised by the resolver or by either party, also with no deadline and no pause on it."
          }
        </P>
        <P>
          {
            "What is absent here is the part to design around. The refund and the cancel both refuse every status but Funded, so at FiatPaid no clock moves the money and no call moves it without a key. A trade whose release never comes, and which nobody disputes, stays at FiatPaid with no deadline working on it either way, none that pays it out and none that gives it back. And resolve refuses both parties, so a person can open a dispute at FiatPaid and cannot close one."
          }
        </P>
        <H3>Released or Refunded: only a dispute still reaches a settled trade</H3>
        <P>
          {
            "At Released and at Refunded the only call that still reaches the trade is a dispute. The two parties may each raise one of their own inside the post-settlement window, and the resolver may raise one too, each of them once and no more, and no pause stops any of them. The window is the one the trade was created under, not the one the administrator has set since, and widening it does not reopen a trade that has already settled. A dispute raised at either status moves no USDC when it is resolved: the verdict leaves the payout where it landed, and it establishes liability only when its outcome contradicts the settlement."
          }
        </P>
        <H3>Disputed: who resolves it, and how many signatures that takes</H3>
        <P>
          {
            "At Disputed the only call that acts is resolve. The resolver may call it with no deadline on them; the administrator may call it once the resolver's own window has passed; it refuses both parties whatever title they hold; and no pause stops it. What resolving it does, and how many signatures that takes, both follow the status the dispute was raised from. Raised while the trade was Funded, a release sends the USDC to the account receiving it, less the two fee amounts the trade already names, and a refund returns all of it to the account that provided it. That is also the only place at resolution where the contract asks the attestor for anything: the attestor must sign as well, and the administrator's refund after the resolver's window is the one exception to that requirement. Raised at FiatPaid, a release and a refund move the USDC exactly as they do from Funded, and the caller's own signature is the only one on it. Raised at Released or at Refunded, nothing moves, and the verdict establishes liability only when its outcome contradicts the settlement."
          }
        </P>
      </Plain>

      <Band>
        <H2>What your wallet must be able to do, and where your token goes</H2>
        <p className="mt-4 text-[15px] font-medium leading-[1.6] text-lp-ink">
          Read this before you implement the withdrawal.
        </p>
        <P>
          {
            "lolipay's withdrawal does not use withdraw_anchor_account. There is no anchor Stellar account to pay: the USDC is locked in a per-trade Soroban escrow that the person signs inside the interactive page. SEP-24 tells a wallet to wait for pending_user_transfer_start before sending a payment to the anchor's account, and a lolipay withdrawal never reaches that status. A wallet that waits for it waits for a green light that does not arrive, and correctly sends nothing. withdraw_anchor_account, withdraw_memo and withdraw_memo_type are always null."
          }
        </P>
        <H3>What to build instead: open the interactive page and poll the record.</H3>
        <P>
          {
            "That signature happens in the interactive page's own browser context, so the page needs a wallet there that answers an injected request and response protocol over window.postMessage. It posts messages carrying source: 'FREIGHTER_EXTERNAL_MSG_REQUEST' and listens for source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE' from the same window, asking for a connection, then an address, then the network details, then a signature. The network details request is REQUEST_NETWORK_DETAILS, and the page reads networkDetails.networkPassphrase from the reply. The address must be the withdrawal's own account. The passphrase must equal the one the transaction was built for, which is the testnet one, Test SDF Network ; September 2015. If the reply to SUBMIT_TRANSACTION names a signerAddress, it must be the same account. If the address is missing or is not that account, or if the passphrase is missing or different, the page stops before it asks for a signature, so nothing is signed. If signerAddress names another account, the wallet has already signed, but the page does not send that signature to the network. A withdrawal makes two of these signing requests. Between them sit the provider's rupiah transfer and the provider's own on-chain call marking it sent, and your wallet drives neither: a withdrawal whose provider never sends sits at pending_anchor, and no second signature is asked for. Two further things stay yours. The protocol is Freighter's, and its SUBMIT_TRANSACTION message asks your wallet to sign, not to send - it answers with signedTransaction, and the interactive page broadcasts it, so a wallet that reads the name literally and submits will put the same transaction on the network twice. And the approval prompt is yours: a wallet that answers a signing request without asking the person, and without checking which origin asked, is a signer that any page can drive. A withdrawal asks for two signatures on it, not one: the first locks the USDC in escrow, the second releases it once the rupiah has arrived."
          }
        </P>
        <P>
          {
            'The consequence to design around: if your wallet opens SEP-24 interactive URLs in an embedded webview with no injected provider, a withdrawal cannot finish there. The page says so in words rather than failing silently - when it cannot reach a wallet for the first signature it tells the person to install the Varial browser extension, formerly called Freighter, and add the account of the withdrawal to it, or to turn Varial on, and then to reload the page. A deposit asks your wallet for no signature at all - the interactive page never puts a signing request in front of a depositor. What it does ask for comes earlier and applies to both directions: identity is settled before any amount is entered or any escrow exists, and the screen that hands the person to our verification partner is a link marked to open in a new window. If your webview does not open one, an unverified depositor stops at that screen and no order is created - so test that link in whatever context you open interactive URLs in. What a deposit waits on after that is described under pending_user_transfer_start and pending_anchor below.'
          }
        </P>
        <P>
          {
            'Where your token goes on a deposit. A deposit credits the base Stellar account your SEP-10 token speaks for. The anchor splits a memo off the token subject and unwraps an M address to its G base before it sets to, and it publishes deposit_memo as null. If you are custodial and you attribute incoming payments by memo or by muxed sub-account, the payment lands on the base account with nothing to attribute it by: reconcile by the SEP-24 transaction id and the stellar_transaction_id on the record, never by memo.'
          }
        </P>
        <P>
          {
            'The destination has to exist already and hold a USDC trustline. /sep24/info publishes features.account_creation and features.claimable_balances; read them. An order opened for an account with no USDC trustline is refused as it is opened, with the reason in the response body, rather than stranding at settlement.'
          }
        </P>
        <H3>SEP-10, and the parts of it you cannot guess.</H3>
        <Points
          items={[
            "The challenge carries its own lifetime in the transaction's timebounds. Read it there rather than assuming a value.",
            'A challenge is single-use. Presenting the same one a second time is refused.',
            'An M muxed account is accepted as the account parameter.',
            'A memo is accepted as a 64-bit unsigned integer.',
            'A memo together with a muxed account is refused with a 400. The two are mutually exclusive.',
            'An account that exists on the network is verified against its own signers at its medium threshold, so a multisig wallet authenticates normally. An account that does not exist is verified against its own key.',
            "The token's subject is the account it speaks for, in one of three forms: the G address, G:memo when a memo was used, or the M address when a muxed account was used. Parse it; do not assume one form.",
            "client_domain and home_domain are accepted as parameters and are not honoured. The challenge is always built for this anchor's own home domain, and a home_domain this anchor does not serve returns a challenge rather than an error. Do not rely on either.",
          ]}
        />
        <P>
          {
            "What your token is scoped to. A SEP-10 token reaches the SEP-24 and SEP-12 surface and nothing else, held there by two mechanisms rather than by a list somebody maintains. Every authenticated route admits only the anchor's own session class by default, so a route accepts a SEP-10 token only where it names that class explicitly; and role resolution refuses to promote any class but session before it reads either the administrator list or the provider table. No configuration on this side widens a depositor's token."
          }
        </P>
        <P>
          {
            'min_amount and max_amount on /sep24/info are per transaction, and they are not the only limits that apply. When the anchor refuses, the reason is in the response body rather than in the status code alone. Read the body.'
          }
        </P>
      </Band>

      <Plain>
        <H2>Identity</H2>
        <P>
          {
            `Identity verification is required before a deposit trade can open, and it is performed by a third-party identity provider. Neither your wallet nor lolipay renders those screens: the interactive page links out to the identity provider's own page with target="_blank", so the person leaves it to verify and may not come back the same way. The interactive page refreshes itself and picks the result up on its own. Keep it reachable, and do not treat the person leaving it, or finishing on another device, as an abandoned flow.`
          }
        </P>
        <P>
          {
            "Verification is bound to the verified person, not to the string in the token's subject. One completed verification authorises every Stellar account this anchor accepts for that person, and a memo or a muxed sub-account does not create a second identity to verify. If you are custodial and you model one end user per memo or per sub-account, this is where your model and this anchor's differ: those sub-accounts share one verification, and an erasure under any of them erases it for all."
          }
        </P>
        <P>SEP-12 lives at KYC_SERVER and every route needs a SEP-10 token.</P>
        <Points
          items={[
            'GET /customer returns what this anchor holds and what it still needs. It is where your wallet reads identity state; the SEP-24 transaction record also carries kyc_verified, except while its status is completed, refunded or expired, when the field is left out. A missing kyc_verified does not mean false. On testnet, kyc_verified can be true after a test identity check, which does not confirm a real document.',
            'PUT /customer accepts the text fields that GET /customer names, as JSON, a URL-encoded form or multipart, and answers 202. It takes no files: a request that carries one is refused, because the person shows their document to the identity provider. You can leave out account and memo, because your token already names the customer. If you send account, send the G address, also when your token is for an M address. Send memo only when your token carries a separate memo, and send the same one. Anything else is refused. If you send an id, send the one this anchor returned for this customer. The id of another customer answers 404.',
            'DELETE /customer/:account removes the verification this anchor holds for that person and clears the contact detail stored with it. It does not remove everything. The person\'s orders stay, with the payout account given for them. If an identity was refused, the anchor keeps that fact and clears its details. Records held by the identity provider are not deleted by this request. The request is refused with a 409, and nothing is removed, while the person has an order with USDC locked in escrow that is not yet marked as paid on chain and whose time limit has not passed. Once the order is marked as paid on chain, or is in dispute, it no longer stops the request. The message gives the time after which you can send the request again. Show it to the person as it is, and send the request again yourself, because the anchor does not do it later.',
          ]}
        />
        <P>
          {
            'A refusal is final on this anchor. Once an identity is refused, sending the same details again is refused too, and the person is told so plainly rather than being left to retry. Your wallet does not need to poll for a refusal to clear, and should not offer the person a retry.'
          }
        </P>
      </Plain>

      <Band>
        <H2>The transaction record</H2>
        <P>
          {
            'This anchor does not send callback or on_change_callback. A wallet learns of a change by polling GET /sep24/transaction.'
          }
        </P>
        <FieldList
          id="deposit-statuses"
          caption="Deposit, and the statuses this anchor reports"
          columns={['status', 'What it means']}
          rows={[
            {
              term: 'incomplete',
              detail:
                'The interactive flow is open and no trade exists behind it. Nothing is committed and no money has moved.',
            },
            {
              term: 'pending_anchor',
              detail:
                "In most cases the anchor is working and nothing is being asked of the person: a provider is being matched, or the person has reported that the rupiah was sent and the provider has been asked to check their own account for it. Nothing on the SEP-24 surface advances that second wait: the report the person filed is unsigned and moves nothing on chain, and the provider cannot mark the transfer received - the escrow does not admit them to that call. It ends when this anchor records the transfer against the order, and the provider's own confirmation is what releases the escrow at the step after that. Render message, which tells the person not to send a second time. This anchor does not report pending_external for that wait. pending_anchor also covers a deposit whose USDC is locked in escrow while this anchor holds back the provider's account. The person must not send rupiah then. Render message as it is, show no payment instruction of your own, and keep polling the transaction. user_action_required_by is not sent. GET /customer shows whether this anchor still needs something from the person. The status can go back to pending_user_transfer_start, also on a transaction that reported it before. user_action_required_by then carries the original deadline, which does not move.",
            },
            {
              term: 'pending_user_transfer_start',
              detail:
                "A provider is matched, the USDC is locked in escrow, and the person has been asked to send the rupiah to the provider's account. The destination is on the interactive page, not in this record: render message, which tells the person where to look, and keep that page reachable. user_action_required_by carries the deadline.",
            },
            {
              term: 'completed',
              detail:
                "The escrow released and the net USDC is on the person's account. stellar_transaction_id and completed_at are set.",
            },
            {
              term: 'refunded',
              detail:
                'The trade closed without completing, and no USDC was sent to the person. It does not tell you whether the person sent the rupiah: the escrow can return to the provider either because the rupiah never arrived or because the provider did not confirm one that did. Render message. It covers the transfer receipt and does not end there: it goes on to name a page the person can sign in to with the same wallet, and what to look for there. A wallet that shows only the receipt clause drops that. lolipay emits no refunds object on a deposit, because the escrow returns to the provider and not to the person, so there is no refund figure here to show anyone. stellar_transaction_id is null here, because no transfer completed the deposit. amount_out and fee_details still show the amounts that were agreed, although the escrow sent no USDC to the person and took no fee.',
            },
            {
              term: 'expired',
              detail:
                'This anchor gave up on the order: because the person cancelled it, because it went stale before a provider funded it, or because this anchor stood the provider down. It does not by itself tell you that no escrow was funded, and it is not terminal. Do not present it to the person as final, and do not stop polling on it: a transaction that reports expired can afterwards report any status this anchor reports for a live trade, up to completed or refunded.',
            },
          ]}
        />
        <FieldList
          id="withdrawal-statuses"
          caption="Withdrawal, and the statuses this anchor reports"
          columns={['status', 'What it means']}
          rows={[
            {
              term: 'incomplete',
              detail:
                "The interactive flow is open and no trade exists behind it. No USDC has left the person's account.",
            },
            {
              term: 'pending_anchor',
              detail:
                'The anchor is working: the USDC is locked and the provider has been asked to send the rupiah. Nothing is being asked of the person. A withdrawal in dispute has the same status, so this status alone does not mean the provider is paying.',
            },
            {
              term: 'pending_user',
              detail:
                'The person has something to sign or confirm in the interactive page. message says which of the two signatures is being asked for, and user_action_required_by carries the deadline where there is one. To send the person back, open more_info_url in the browser they started in. While their session there lasts and their identity check still stands, it returns them to the interactive page on pending_user, and on pending_anchor while the provider is paying. Otherwise it shows a public status page with nothing to sign.',
            },
            {
              term: 'completed',
              detail:
                'The escrow released to the provider and the rupiah has been sent. completed_at is when the escrow released. stellar_transaction_id is the transaction that locked the USDC in escrow, not the release, and it is null when this anchor has no record of that lock. The page at more_info_url shows the release once this anchor has recorded it.',
            },
            {
              term: 'refunded',
              detail:
                'The trade closed without completing, and the locked USDC returned to the person. completed_at is when it returned. stellar_transaction_id is still the transaction that locked the USDC, not the return, and it is null when this anchor has no record of that lock. Once this anchor has recorded the return, refunds.payments carries it with id_type stellar, amount_refunded equals amount_in, the refund fees are zero, amount_out is 0, and the page at more_info_url shows the return. If this anchor has no record of the return transaction, no refunds object is sent, amount_out is still the rupiah amount, and that page shows no transaction for the return.',
            },
            {
              term: 'expired',
              detail:
                'This anchor gave up on the order: because the person cancelled it, because the signing window passed, or because this anchor stood the provider down. It does not by itself tell you that the USDC was never locked, and it is not terminal. Do not stop polling on it, and do not tell the person their USDC is untouched: a withdrawal that reports expired can still be holding it in escrow, and can afterwards report any status this anchor reports for a live trade, up to completed or refunded.',
            },
          ]}
        />
        <P>
          {
            'Two statuses appear in one direction only, and that absence is information rather than a gap: pending_user_transfer_start is deposit-only, pending_user is withdrawal-only. Your wallet will not see either in the other direction.'
          }
        </P>
        <P>
          {
            'pending_anchor also covers an open dispute, in both directions. A dispute can be opened after a trade has closed, so completed and refunded can go back to pending_anchor. A wallet that stopped reading the record at completed or refunded must read it again to see this. When that dispute is decided, the earlier status comes back. Until then completed_at and refunds are not sent, a deposit carries no stellar_transaction_id, and the amount_out of a refunded withdrawal is the rupiah amount again. The record does not say that a dispute is open.'
          }
        </P>
        <P>
          {
            "The same point in a trade does not map to the same status in both directions, which is why these are two tables and not one. The person's role reverses: on a withdrawal the person locks the USDC and the provider sends the rupiah, and on a deposit it is the other way round. So a point where a deposit reports pending_anchor can report pending_user on a withdrawal, and a point where a withdrawal reports pending_anchor can report pending_user_transfer_start on a deposit. Branch on kind before you branch on status."
          }
        </P>
        <P>
          {
            "Render message verbatim. It is the anchor's own instruction to the person, composed per transaction rather than per status: one status produces different sentences depending on which deadline has passed and whether the person has already reported a transfer. A wallet that writes its own copy from the status string will tell the person something false, such as that a transfer is still expected after the window closed, or that a deposit waits on them when it waits on a provider. Show message, and put your own copy around it rather than in place of it."
          }
        </P>
        <P>
          {
            "Three more things about the record. fee_details carries total and asset; the top-level amount_fee is deprecated in SEP-24 and this anchor does not emit it (refunds.amount_fee, on a refunded withdrawal, is a different field), so read amount_in, amount_out and fee_details, which are the three figures the person is agreeing to. completed_at appears on completed and on refunded. What stellar_transaction_id names depends on kind. On a deposit it appears on completed and names the transaction that settled the escrow. On a refunded deposit it is null, because no transfer completed the deposit. On a withdrawal it names the transaction that locked the USDC, and it is present from the moment this anchor has recorded that lock, whatever the status. Either field can be absent or null, so read them defensively rather than assuming a hash is there. Asset identifiers use the SEP-38 Asset Identification Format, because SEP-24 requires it: stellar:USDC:issuer on the USDC side and iso4217:currency on the rupiah side. lolipay does not serve SEP-38's quote endpoints."
          }
        </P>
      </Band>

      <Plain>
        <H2>Try it, and who to talk to</H2>
        <P>Four requests, no credentials, from a terminal. Start with the document:</P>
        <Terminal lines={['curl https://lolipay.app/.well-known/stellar.toml']} />
        <P>Then use the URLs you just read out of it:</P>
        <Terminal
          lines={[
            'curl "$TRANSFER_SERVER_SEP0024/info"',
            'curl "$WEB_AUTH_ENDPOINT?account=G..."',
            'curl "$TRANSFER_SERVER_SEP0024/transactions"',
          ]}
        />
        <P>
          {
            '/info returns the assets, the per-transaction limits and the features block. The challenge request returns a transaction as XDR. /transactions without a token answers 403, with this endpoint requires a SEP-10 token in the body; this anchor answers 403 there rather than 401, so match on the body and not on the code.'
          }
        </P>
        <P>
          {
            "The sequence stops at the challenge, because the next step is a signature and curl does not sign. Point your SDK's SEP-10 client at WEB_AUTH_ENDPOINT and it takes you the rest of the way."
          }
        </P>
        <P>
          {
            "If you are putting lolipay on a wallet's asset list, write to support@lolipay.app with the corridor you serve, the volume you expect, and the list you want it on. Those three are what tell us whether there is provider liquidity for what you need, and that is the part no document can answer."
          }
        </P>
      </Plain>

      <Footer />
    </div>
  )
}
