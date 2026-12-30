/**
 * Hinglish in Roman letters (docs/COMM-HUB.md "Voice typing"). TinyASR's Hindi model writes English words said inside
 * Hindi in Latin letters and the Hindi ones in Devanagari ("कल का meeting 5 बजे है"); people type Hinglish as
 * "Kal ka meeting 5 baje hai". This turns the Devanagari part into the spelling people use in chats: common words from a
 * list, English words the model wrote in Devanagari ("मैसेज") back in English, everything else by rule. No model, no
 * network. Pure functions.
 */

/** Hindi words whose everyday Roman spelling the rules below wouldn't give. */
const HINDI = `
है hai|हैं hain|हूँ hoon|हूं hoon|हो ho|था tha|थे the|थी thi|थीं thi|मैं main|मै main|में mein|मे mein|हम hum|हमें humein|हमने humne|हमारा hamara|हमारी hamari|हमारे hamare
तुम tum|तुम्हें tumhein|तुम्हारा tumhara|तुम्हारी tumhari|तुम्हारे tumhare|आप aap|आपका aapka|आपकी aapki|आपके aapke|आपको aapko|आपने aapne|आपसे aapse|यह yeh|ये ye|वह woh|वो wo|वे ve|इसे ise|उसे use|उन्हें unhein|इन्हें inhein
मुझे mujhe|मुझको mujhko|मुझसे mujhse|कौन kaun|क्या kya|क्यों kyun|क्यूँ kyun|क्यूं kyun|कैसे kaise|कैसा kaisa|कैसी kaisi|कहाँ kahan|कहां kahan|यहाँ yahan|यहां yahan|वहाँ wahan|वहां wahan|कब kab|जब jab|तब tab|अब ab|अभी abhi|कभी kabhi
नहीं nahi|नही nahi|ना na|न na|मत mat|हाँ haan|हां haan|जी ji|ठीक theek|अच्छा accha|अच्छे acche|अच्छी acchi|बहुत bahut|थोड़ा thoda|थोड़ी thodi|थोड़े thode|ज़्यादा zyada|ज्यादा zyada|कुछ kuch|सब sab|सभी sabhi|लोग log|लोगों logon
और aur|या ya|लेकिन lekin|मगर magar|पर par|से se|को ko|का ka|की ki|के ke|ने ne|तो to|भी bhi|ही hi|कि ki|तक tak|फिर phir|वाला wala|वाली wali|वाले wale|एक ek|दो do|तीन teen|चार char|पाँच paanch|पांच paanch|छह chhe|छः chhe|सात saat|आठ aath|नौ nau|दस das
सौ sau|हज़ार hazaar|हजार hazaar|लाख lakh|करोड़ crore|रुपये rupaye|रुपए rupaye|रुपया rupaya|भाई bhai|भैया bhaiya|यार yaar|सर sir|मैडम madam|मैम ma'am|धन्यवाद dhanyavaad|शुक्रिया shukriya|नमस्ते namaste|नमस्कार namaskar|कृपया kripya|माफ़ maaf|माफ maaf
गई gayi|गए gaye|गये gaye|आई aayi|आए aaye|आये aaye|आएगा aayega|आएगी aayegi|आएंगे aayenge|आऊँगा aaunga|आऊंगा aaunga|आया aaya|आना aana|आने aane|आओ aao|आ aa|जाएगा jayega|जाएगी jayegi|जाएंगे jayenge|जाऊँगा jaunga|जाऊंगा jaunga|नई nayi|नए naye|हुई hui|हुए hue|हुआ hua
समय samay|काम kaam|बात baat|बातें baatein|बाद baad|बारे baare|बार baar|वजह wajah|जगह jagah|तरह tarah|शहर shehar|पहले pehle|पहला pehla|पहली pehli|कहना kehna|कहते kehte|रहना rehna|रहने rehne|रहते rehte|रहता rehta|रहती rehti|चाहिए chahiye|चाहिये chahiye|चाहता chahta|चाहते chahte|चाहती chahti
बाज़ार bazaar|बाजार bazaar|जानकारी jaankari|आज aaj|कल kal|परसों parson|सुबह subah|शाम shaam|रात raat|दिन din|महीना mahina|महीने mahine|साल saal|हफ्ते hafte|हफ़्ते hafte|हफ्ता hafta|हफ़्ता hafta|घंटे ghante|घंटा ghanta|मिनट minute|पैसा paisa|पैसे paise|दोस्त dost
सही sahi|ग़लत galat|गलत galat|दिक्कत dikkat|मुश्किल mushkil|ज़रूर zaroor|जरूर zaroor|ज़रूरत zaroorat|जरूरत zaroorat|ज़रूरी zaroori|जरूरी zaroori|कोशिश koshish|मदद madad|जल्दी jaldi|शुरू shuru|ख़त्म khatam|खत्म khatam|पूरा poora|पूरी poori|पूरे poore|दूसरा doosra|दूसरी doosri|दूसरे doosre
ऊपर upar|नीचे neeche|सामने saamne|पास paas|साथ saath|अगर agar|इसलिए isliye|क्योंकि kyunki|ताकि taaki|वरना warna|शायद shayad|हमेशा hamesha|सिर्फ sirf|सिर्फ़ sirf|बिल्कुल bilkul|बिलकुल bilkul|काफी kaafi|काफ़ी kaafi|वापस wapas|जवाब jawab|सवाल sawal|नाम naam|घर ghar|मेरा mera|तेरा tera
ऐसा aisa|ऐसे aise|ऐसी aisi|वैसे waise|जैसे jaise|जैसा jaisa|इतना itna|उतना utna|कितना kitna|कितने kitne|कितनी kitni|मीठा meetha|भाषा bhasha|हिंदी Hindi|हिन्दी Hindi|भारत Bharat|दिल्ली Delhi|मुंबई Mumbai|मुम्बई Mumbai|दिवाली Diwali
दिखाना dikhana|देखना dekhna|लगता lagta|करूँगा karunga|करूंगा karunga|करूँगी karungi|करूंगी karungi|करूँ karun|करूं karun|दूँगा dunga|दूंगा dunga|दूँ doon|दूं doon|लूँगा lunga|लूंगा lunga|ज़ी ji|इनको inko|उनको unko|ध्यान dhyan|लिए liye|लिये liye|दिए diye|किए kiye|किये kiye
`;

/** English words the model sometimes writes in Devanagari (several spellings each); chats have them in English. */
const ENGLISH = `
मैसेज message|मेसेज message|मैसेजेस messages|मीटिंग meeting|मीटिंग्स meetings|मिटिंग meeting|क्लाइंट client|क्लायंट client|क्लाइंट्स clients|कस्टमर customer|कस्टमर्स customers|टीम team|कॉल call|काल्स calls|कॉल्स calls|चेक check|चैक check|पेमेंट payment|पेमेन्ट payment|पेंडिंग pending|पेन्डिंग pending
प्रपोज़ल proposal|प्रपोजल proposal|प्रोपोज़ल proposal|प्रोपोजल proposal|फॉलो follow|फ़ॉलो follow|फॉलोअप follow-up|फ़ॉलोअप follow-up|फॉलोअप्स follow-ups|अप up|इनवॉइस invoice|इनवॉयस invoice|इन्वॉइस invoice|ईमेल email|इमेल email|ईमेल्स emails|मेल mail|वेबिनार webinar|रिकॉर्डिंग recording|रिकॉर्ड record|वीडियो video|विडियो video|वीडियोस videos|ऑडियो audio
लैंडिंग landing|पेज page|पेजेस pages|फॉर्म form|फ़ॉर्म form|फोरम form|प्लीज please|प्लीज़ please|थैंक thank|थैंक्स thanks|यू you|सॉरी sorry|ओके okay|ओ.के. okay|हेलो hello|हैलो hello|हाय hi|बाय bye|यस yes|नो no
बजट budget|रिजल्ट result|रिज़ल्ट result|रिजल्ट्स results|रिज़ल्ट्स results|ऐड ad|एड ad|ऐड्स ads|एड्स ads|कैंपेन campaign|कैम्पेन campaign|लीड lead|लीड्स leads|सेल sale|सेल्स sales|टारगेट target|मार्केटिंग marketing|फनल funnel|फ़नल funnel|वेबसाइट website|लिंक link|लिंक्स links|डोमेन domain|कंटेंट content|डिज़ाइन design|डिजाइन design|डिज़ाइनर designer|लोगो logo|इमेज image|पोस्ट post|पोस्टर poster|रील reel|रील्स reels|क्रिएटिव creative
लॉन्च launch|लॉंच launch|प्रोजेक्ट project|प्रॉजेक्ट project|डिस्कशन discussion|डिस्कस discuss|अपडेट update|अपडेट्स updates|रिपोर्ट report|रिपोर्ट्स reports|फाइल file|फ़ाइल file|फाइल्स files|फोल्डर folder|फ़ोल्डर folder|डॉक्यूमेंट document|डॉक्युमेंट document|शीट sheet|स्क्रीनशॉट screenshot|स्क्रीन screen|शेयर share|सेंड send|अपलोड upload|डाउनलोड download|डिलीट delete|एडिट edit|सेव save|फिक्स fix|फ़िक्स fix|इश्यू issue|इशू issue|प्रॉब्लम problem|प्रॉब्लेम problem|एरर error|बग bug
टुमारो tomorrow|टुमॉरो tomorrow|टुमोरो tomorrow|टमोरो tomorrow|टमारो tomorrow|टुडे today|मॉर्निंग morning|ईवनिंग evening|इवनिंग evening|आफ्टरनून afternoon|नाइट night|वीक week|वीकेंड weekend|मंथ month|मंडे Monday|ट्यूज़डे Tuesday|ट्यूजडे Tuesday|वेडनेसडे Wednesday|थर्सडे Thursday|फ्राइडे Friday|फ़्राइडे Friday|सैटरडे Saturday|संडे Sunday|टाइम time|डेट date|नेक्स्ट next|लास्ट last|लेट late|डेडलाइन deadline
जॉइन join|ज्वाइन join|जॉब job|ऑफिस office|ऑफ़िस office|मैनेजर manager|अकाउंट account|एकाउंट account|अकाउंट्स accounts|बैंक bank|ट्रांसफर transfer|ट्रांसफ़र transfer|रिफंड refund|रिफ़ंड refund|प्राइस price|डिस्काउंट discount|ऑफर offer|ऑफ़र offer|कोर्स course|मॉड्यूल module|मेंबर member|मेंबर्स members|कम्युनिटी community|ग्रुप group|चैनल channel|चैट chat|नंबर number|नम्बर number|फोन phone|फ़ोन phone|मोबाइल mobile|ऐप app|एप app|लॉगिन login|पासवर्ड password|ओटीपी OTP|यूज़र user|यूजर user|सिस्टम system|सॉफ्टवेयर software|सॉफ़्टवेयर software|इंटरनेट internet|ऑनलाइन online|ऑफलाइन offline
व्हाट्सएप WhatsApp|व्हाट्सऐप WhatsApp|वॉट्सऐप WhatsApp|वाट्सएप WhatsApp|फेसबुक Facebook|फ़ेसबुक Facebook|इंस्टाग्राम Instagram|यूट्यूब YouTube|गूगल Google|ज़ूम Zoom|मेटा Meta|सीआरएम CRM|जीएसटी GST|यूपीआई UPI
बिजनेस business|बिज़नेस business|कंपनी company|कम्पनी company|सर्विस service|सपोर्ट support|टिकट ticket|प्लान plan|पैकेज package|स्ट्रेटजी strategy|आइडिया idea|फीडबैक feedback|फ़ीडबैक feedback|अप्रूव approve|अप्रूवल approval|कन्फर्म confirm|कंफर्म confirm|कैंसिल cancel|शेड्यूल schedule|रिशेड्यूल reschedule|अपॉइंटमेंट appointment|कैलेंडर calendar|रिमाइंडर reminder|टास्क task|टास्क्स tasks|प्रायोरिटी priority|अर्जेंट urgent|इंपॉर्टेंट important|इम्पोर्टेन्ट important|रेडी ready|डन done|फाइनल final|फ़ाइनल final|स्टार्ट start|स्टॉप stop|ट्राई try|वर्क work|सेट set|सेटअप setup|टेस्ट test|टेस्टिंग testing|लाइव live|ड्राफ्ट draft|ड्राफ़्ट draft|पब्लिश publish|कॉपी copy|रिप्लाई reply|कमेंट comment|क्वेश्चन question|प्रॉपर proper|परफेक्ट perfect|गुड good|नाइस nice|ग्रेट great|वेट wait|क्लियर clear|डिटेल detail|डिटेल्स details|एक्सेस access|इनवाइट invite|नोट note|नोट्स notes|पॉइंट point|पॉइंट्स points|ऑर्डर order|प्रोडक्ट product|प्रॉडक्ट product|रिव्यू review|न्यू new|ओल्ड old|फ्री free|फ़्री free|पेड paid|ऑटोमेशन automation|टेम्पलेट template|टेम्प्लेट template|कोड code|बटन button|सेक्शन section|हेडलाइन headline|कॉन्टैक्ट contact|कॉन्टेक्ट contact
`;

const NUKTA = "़";
const VIRAMA = "्";
const parse = (list: string) =>
  list.trim().split(/[|\n]/).map((e) => {
    const at = e.indexOf(" ");
    return [e.slice(0, at).normalize("NFC"), e.slice(at + 1)] as const;
  });

/** One way to write the spellings that mean the same sound: no dots under letters, one nasal sign, ॉ as ो. */
const loose = (w: string) =>
  w.normalize("NFD").replaceAll(NUKTA, "").replace(/ँ/g, "ं").replace(/[ङञणनम]्(?=[क-ह])/g, "ं").replace(/ॉ/g, "ो").replace(/ऑ/g, "ओ").replace(/ये/g, "ए").replace(/\u200d|\u200c/g, "");

const EXACT = new Map([...parse(ENGLISH), ...parse(HINDI)]);
// Hindi last, so where two loosen to the same word (के / के…) the Hindi one is used.
const LOOSE = new Map([...parse(ENGLISH), ...parse(HINDI)].map(([k, v]) => [loose(k), v]));

const VOWELS: Record<string, string> = { अ: "a", आ: "aa", इ: "i", ई: "ee", उ: "u", ऊ: "oo", ऋ: "ri", ए: "e", ऐ: "ai", ऑ: "o", ऍ: "e", ओ: "o", औ: "au" };
const SIGNS: Record<string, string> = { "ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "ृ": "ri", "े": "e", "ै": "ai", "ॅ": "e", "ॉ": "o", "ो": "o", "ौ": "au" };
const CONSONANTS: Record<string, string> = {
  क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "n", च: "ch", छ: "chh", ज: "j", झ: "jh", ञ: "n", ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n", त: "t", थ: "th", द: "d", ध: "dh", न: "n",
  प: "p", फ: "ph", ब: "b", भ: "bh", म: "m", य: "y", र: "r", ल: "l", ळ: "l", व: "v", श: "sh", ष: "sh", स: "s", ह: "h",
};
const DOTTED: Record<string, string> = { क: "q", ख: "kh", ग: "g", ज: "z", ड: "d", ढ: "dh", फ: "f", य: "y" };

/** One sound group: its consonants, then a vowel ("" when silent or joined, "a" when unwritten) and a nasal. */
type Unit = { c: string; v: string; inherent: boolean; nasal: boolean };

function units(word: string): Unit[] {
  const chars = [...word.normalize("NFD")];
  const out: Unit[] = [];
  let cluster = "";
  const push = (v: string, inherent: boolean) => {
    out.push({ c: cluster, v, inherent, nasal: false });
    cluster = "";
  };
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    const base = CONSONANTS[ch];
    if (base) {
      const dotted = chars[i + 1] === NUKTA;
      if (dotted) i++;
      let roman = (dotted && DOTTED[ch]) || base;
      const next = chars[i + 1];
      if (ch === "व" && (next === "ा" || cluster)) roman = "w";
      // ज्ञ is said "gy"; च्छ and च्च are written "cch".
      if (ch === "ञ" && cluster.endsWith("j")) {
        cluster = cluster.slice(0, -1) + "gy";
        roman = "";
      }
      if (cluster === "ch" && roman.startsWith("ch")) {
        cluster = "c";
        roman = "ch";
      }
      cluster += roman;
      if (next === VIRAMA) i++;
      else if (next && SIGNS[next]) {
        push(SIGNS[next], false);
        i++;
      } else push("a", true);
    } else if (VOWELS[ch]) push(VOWELS[ch], false);
    else if (ch === "ं" || ch === "ँ") {
      const last = out.at(-1);
      if (last) last.nasal = true;
    } else if (ch === "ः") cluster += "h";
  }
  if (cluster) out.push({ c: cluster, v: "", inherent: false, nasal: false });
  return out;
}

/** A Devanagari word by rule: unwritten vowels dropped where they're silent, long vowels as people type them. */
function byRule(word: string): string {
  const u = units(word);
  const last = u.length - 1;
  // The unwritten "a" is silent at the end of a word, and between two spoken syllables (कर-ना: "karna").
  if (last > 0 && u[last]!.inherent && !u[last]!.nasal) u[last]!.v = "";
  for (let i = last - 1; i > 0; i--) {
    const [before, me, after] = [u[i - 1]!, u[i]!, u[i + 1]!];
    if (me.inherent && !me.nasal && me.c.length <= 2 && before.v && !before.nasal && after.v && after.c && after.c.length <= 2) me.v = "";
  }
  const closed = u.filter((x) => x.v).length === 1 && !u[last]!.v;
  let out = "";
  u.forEach((x, i) => {
    const prev = u[i - 1];
    let v = x.v;
    // Long vowels are written long only in short closed words (काम "kaam", ठीक "theek"), or as the word's first letter (आपस "aapas").
    if (!closed && !(v === "aa" && i === 0 && !x.c)) v = v === "aa" ? "a" : v === "ee" ? "i" : v === "oo" ? "u" : v;
    // Two vowels in a row: "gayi", "jayenge", "liye"; भाई stays "bhai".
    if (!x.c && prev?.v && ((v === "i" && prev.inherent) || (x.v === "e" && /^(a|aa|i)$/.test(prev.v)))) v = `y${v}`;
    out += x.c + v;
    if (x.nasal) out += /^[pbm]/.test(u[i + 1]?.c ?? "") ? "m" : "n";
  });
  return out;
}

/** One Devanagari word in Roman letters. */
export function romanizeWord(word: string): string {
  const w = word.normalize("NFC");
  return EXACT.get(w) ?? LOOSE.get(loose(w)) ?? byRule(w);
}

/** Mixed Devanagari and Latin text, all in Roman letters, sentences starting with a capital. */
export function toHinglish(text: string): string {
  return text
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
    .replace(/\s*[।॥]/g, ".")
    .replace(/[ऀ-ॣॱ-ॿ\u200c\u200d]+/g, romanizeWord)
    .replace(/(^|[.?!]\s+|\n)(\p{Ll})/gu, (_, before: string, first: string) => before + first.toUpperCase());
}
