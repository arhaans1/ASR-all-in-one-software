/**
 * A page with the parts of Google Meet's the bot goes by (labels, roles, tiles, captions). Test code drives it: admit(),
 * caption(name, text), mark(name), end(). It plays a tone once inside, so a recording can be listened to.
 */
export const FAKE_MEET = `<!doctype html><html lang="en"><body>
<div id="door">
  <button aria-label="Continue without microphone and camera" onclick="this.remove()"><span>Continue without microphone and camera</span></button>
  <input type="text" aria-label="Your name"><button id="ask" onclick="ask()"><span>Ask to join</span></button>
</div>
<script>
var asked = "", signedIn = "", chat = [];
var tile = (id, name) => '<div data-participant-id="' + id + '"><div jsname="QgSmzd" class="quiet"></div><video></video><span class="notranslate">' + name + '</span></div>';
function ask() {
  asked = signedIn || document.querySelector("input").value;
  document.body.innerHTML = '<p>Asking to be let in...</p><button aria-label="Leave call"></button>';
}
/** The door as someone signed in and invited sees it. */
function signIn(name) { signedIn = name; document.querySelector("input").remove(); document.querySelector("#ask").textContent = "Join now"; }
function admit() {
  document.body.innerHTML = tile("a", asked) + tile("b", "Asha Rao") +
    '<button aria-label="Turn on captions" onclick="captionsOn(this)"></button><button aria-label="Chat with everyone" onclick="openChat()"></button><button aria-label="Leave call" onclick="end()"></button>';
  try {
    var a = new AudioContext(), o = a.createOscillator();
    o.frequency.value = 440; o.connect(a.destination); o.start();
  } catch {}
}
function captionsOn(b) {
  b.setAttribute("aria-label", "Turn off captions");
  document.body.insertAdjacentHTML("beforeend", '<div role="region" aria-label="Captions"><div id="lines"></div></div>');
}
function caption(name, text) {
  var last = document.querySelector("#lines > div:last-child");
  if (!last || last.dataset.n !== name) {
    document.querySelector("#lines").insertAdjacentHTML("beforeend", '<div><div><img alt=""><div><span></span></div></div><div class="t"></div></div>');
    last = document.querySelector("#lines > div:last-child");
    last.dataset.n = name;
    last.querySelector("span").textContent = name;
  }
  last.querySelector(".t").textContent = text;
}
function mark(name) { for (var t of document.querySelectorAll("[data-participant-id]")) if (t.textContent.includes(name)) t.firstChild.className = "talk" + Math.random(); }
function openChat() {
  if (document.querySelector("textarea")) return document.querySelector("textarea").remove();
  document.body.insertAdjacentHTML("beforeend", '<textarea aria-label="Send a message"></textarea>');
  document.querySelector("textarea").onkeydown = (e) => { if (e.key === "Enter") chat.push(e.target.value); };
}
function end() { document.body.innerHTML = "<h1>You left the meeting</h1><button>Return to home screen</button>"; }
</script></body></html>`;
