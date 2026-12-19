export const FUND_SCRIPT_PATH = 'fund.js';
export const RELEASE_SCRIPT_PATH = 'release.js';

export function renderSignScript(id: string, kind: 'fund' | 'release', rpcUrl: string): string {
  const txPath = kind === 'fund' ? 'fund-tx' : 'release-tx';
  const done = kind === 'fund'
    ? 'Your USDC is in escrow. Taking you to the next step…'
    : 'Confirmed. The escrow has been released and this withdrawal is finished.';
  const expired = kind === 'fund'
    ? 'This page has expired, so it cannot finish this step. Nothing was signed. If your USDC was not locked by the time shown above, nothing left your wallet and this withdrawal expires. You can start a new one from your wallet.'
    : 'This page has expired, so it cannot finish this step. Nothing was signed, so this page released nothing. Release it only if the rupiah is in your bank account. Your USDC stays in escrow until you release it or a dispute is decided.';
  const silent = kind === 'fund'
    ? null
    : 'Varial, formerly called Freighter, did not answer this page. Nothing was signed, so this page released nothing. If Varial is installed in this browser, turn it on and reload this page. Your USDC stays in escrow until you release it or a dispute is decided.';
  return `(function () {
  var out = document.getElementById('out');
  var go = document.getElementById('go');
  var base = ${JSON.stringify('/sep24/interactive/' + id)};
  var RPC = ${JSON.stringify(rpcUrl)};
  var expected = go.getAttribute('data-account') || '';
  function say(t) { out.textContent = t; }
  function short(a) { return a.slice(0, 5) + '\u2026' + a.slice(-5); }
  function refuse(t, final) { return { refusal: t, final: Boolean(final) }; }
  function networkName(p) {
    if (p === 'Test SDF Network ; September 2015') return 'Test Net';
    if (p === 'Public Global Stellar Network ; September 2015') return 'Main Net';
    return null;
  }

  function ask(type, extra, timeoutMs) {
    return new Promise(function (resolve) {
      var messageId = Date.now() + Math.random();
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        window.removeEventListener('message', onReply);
        resolve(null);
      }, timeoutMs);
      function onReply(ev) {
        if (ev.source !== window) return;
        var d = ev.data;
        if (!d || d.source !== 'FREIGHTER_EXTERNAL_MSG_RESPONSE') return;
        if (d.messagedId !== messageId && d.messageId !== messageId) return;
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.removeEventListener('message', onReply);
        resolve(d);
      }
      window.addEventListener('message', onReply, false);
      var msg = { source: 'FREIGHTER_EXTERNAL_MSG_REQUEST', messageId: messageId, type: type };
      for (var k in extra) { if (Object.prototype.hasOwnProperty.call(extra, k)) msg[k] = extra[k]; }
      window.postMessage(msg, window.location.origin);
    });
  }

  say('Checking for a wallet in this browser…');
  ask('REQUEST_CONNECTION_STATUS', {}, 4000).then(function (reply) {
    if (!reply || !reply.isConnected) {
      say(${JSON.stringify(silent)} || 'Varial, formerly called Freighter, did not answer this page. Install the Varial browser extension in this browser, add the account ' + short(expected) + ' to it, then reload this page.');
      go.disabled = true;
      return;
    }
    say('A wallet is ready. Press the button when you are.');
  });

  function rpc(method, params) {
    return fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: method, params: params }),
    }).then(function (res) { return res.json(); });
  }

  function confirmed(hash) {
    var deadline = Date.now() + 90000;
    function look() {
      return rpc('getTransaction', { hash: hash }).then(
        function (j) {
          var status = j && j.result && j.result.status;
          if (status === 'SUCCESS') return true;
          if (status === 'FAILED') {
            throw new Error('the network applied it and it failed — nothing moved');
          }
          return again();
        },
        function () { return again(); },
      );
    }
    function again() {
      if (Date.now() > deadline) return null;
      return new Promise(function (r) { setTimeout(r, 2000); }).then(look);
    }
    return look();
  }

  go.addEventListener('click', function () {
    go.disabled = true;
    say('Asking your wallet for its address…');
    ask('REQUEST_ACCESS', {}, 120000)
      .then(function (access) {
        if (!access || !access.publicKey) throw new Error('the wallet did not give an address');
        if (!expected) {
          throw refuse('This page does not know which account this withdrawal belongs to. Nothing was signed. Reload this page, then press the button again.');
        }
        if (access.publicKey !== expected) {
          throw refuse('Varial is connected to ' + short(access.publicKey) + ', but this withdrawal belongs to ' + short(expected) + '. Nothing was signed. Switch Varial to ' + short(expected) + ', then press the button again.');
        }
        say('Building the transaction…');
        return fetch(base + '/${txPath}', { credentials: 'same-origin' }).then(function (r) {
          if (r.status === 401) throw refuse(${JSON.stringify(expired)}, true);
          return r.json().then(function (j) {
            if (!r.ok || !j.xdr) throw new Error(j.message || 'this anchor could not build it');
            return j;
          });
        });
      })
      .then(function (built) {
        return ask('REQUEST_NETWORK_DETAILS', {}, 10000).then(function (net) {
          var details = net && net.networkDetails;
          var reported = details && details.networkPassphrase;
          var name = networkName(built.networkPassphrase);
          if (!reported) {
            throw refuse('Varial did not tell this page which network it is on. Nothing was signed. ' + (name ? 'Check that Varial is set to ' + name : 'Check Varial\\'s network setting') + ', then press the button again.');
          }
          if (reported !== built.networkPassphrase) {
            throw refuse(name
              ? 'This withdrawal is on ' + name + ', but Varial is set to a different network. Nothing was signed. Switch Varial to ' + name + ', then press the button again.'
              : 'Varial is on a different Stellar network from this withdrawal. Nothing was signed. Switch Varial to the network this withdrawal uses, then press the button again.');
          }
          return built;
        });
      })
      .then(function (built) {
        say('Your wallet should be asking you to approve it now.');
        return ask('SUBMIT_TRANSACTION', {
          transactionXdr: built.xdr,
          networkPassphrase: built.networkPassphrase,
          accountToSign: expected,
        }, 180000).then(function (signed) {
          if (!signed) throw new Error('the wallet never answered');
          if (signed.apiError || !signed.signedTransaction) throw new Error('the wallet refused');
          if (signed.signerAddress && signed.signerAddress !== expected) {
            throw refuse('Varial signed with ' + short(signed.signerAddress) + ', but this withdrawal belongs to ' + short(expected) + '. This page did not send that signature, so it moved no USDC. Switch Varial to ' + short(expected) + ', then press the button again.');
          }
          return { signed: signed.signedTransaction, networkPassphrase: built.networkPassphrase };
        });
      })
      .then(function (r) {
        say('Sending it to the network…');
        return rpc('sendTransaction', { transaction: r.signed }).then(function (j) {
          var status = j && j.result && j.result.status;
          if (j && j.error) throw new Error(j.error.message || 'the network refused it');
          if (status === 'ERROR') {
            throw refuse('The Stellar network refused this transaction, so it moved no USDC. Check that Varial is using ' + short(expected) + ' and that the account has XLM for the network fee, then press the button again.');
          }
          if (status === 'TRY_AGAIN_LATER') {
            throw refuse('The Stellar network did not accept this transaction yet, so this attempt moved no USDC. Wait a few seconds, then press the button again.');
          }
          if (status !== 'PENDING' && status !== 'SUCCESS' && status !== 'DUPLICATE') {
            throw new Error('the network answered ' + status);
          }
          return j.result.hash;
        });
      })
      .then(function (hash) {
        say('Waiting for the network to apply it…');
        return confirmed(hash);
      })
      .then(function (applied) {
        say(applied
          ? ${JSON.stringify(done)}
          : 'Sent. The network has not said yet whether it applied — this page will show you where it stands.');
        setTimeout(function () { window.location.reload(); }, 5000);
      })
      .catch(function (e) {
        if (e && e.refusal) {
          say(e.refusal);
          go.disabled = !!e.final;
          return;
        }
        say('That did not go through: ' + (e && e.message ? e.message : String(e)) + ' — you can press the button again.');
        go.disabled = false;
      });
  });
})();`;
}
