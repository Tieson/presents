/* "iPhone · Safari 18" from a User-Agent header, for the log of unwraps in the workshop */
(function () {
  const BROWSERS = [
    [/Messenger|Orca-Android/, "Messenger"],
    [/FBAN|FBAV|FB_IAB/, "Facebook"],
    [/Instagram/, "Instagram"],
    [/WhatsApp/, "WhatsApp"],
    [/(?:SznProhlizec|Seznam)\/(\d+)/, "Seznam"],
    [/(?:Edg|EdgA|EdgiOS)\/(\d+)/, "Edge"],
    [/(?:OPR|OPX|OPT)\/(\d+)/, "Opera"],
    [/SamsungBrowser\/(\d+)/, "Samsung Internet"],
    [/Vivaldi\/(\d+)/, "Vivaldi"],
    [/(?:Firefox|FxiOS)\/(\d+)/, "Firefox"],
    [/(?:CriOS|Chrome)\/(\d+)/, "Chrome"],
    [/Version\/(\d+)[\d.]* .*Safari/, "Safari"]
  ];
  function device(ua) {
    const ios = ua.match(/(?:iPhone )?OS (\d+)[_.](\d+)/);
    if (/iPhone/.test(ua)) return ["iPhone", ios ? `iOS ${ios[1]}.${ios[2]}` : ""];
    if (/iPad/.test(ua)) return ["iPad", ios ? `iPadOS ${ios[1]}.${ios[2]}` : ""];
    if (/Android/.test(ua)) {
      // browsers mostly hide the model behind "K"; apps like Messenger still tell it
      const model = ua.match(/Android [\d.]+; (?:[a-z]{2}-[a-z]{2}; )?([^;)]+?)(?: Build\/[^;)]*)?[;)]/i)?.[1]?.trim();
      const known = model && !/^(K|wv|Mobile|Tablet|rv:.*)$/i.test(model) ? model : "";
      return [known || (/Mobile/.test(ua) ? "Telefon s Androidem" : "Tablet s Androidem"), known ? "Android" : ""];
    }
    if (/Windows/.test(ua)) return ["Počítač s Windows", ""];
    if (/CrOS/.test(ua)) return ["Chromebook", ""];
    if (/Macintosh|Mac OS X/.test(ua)) return ["Mac", ""];
    if (/Linux|X11/.test(ua)) return ["Počítač s Linuxem", ""];
    return ["Neznámé zařízení", ""];
  }
  /** → { device, os, browser }; os only where it adds something */
  function describe(ua) {
    ua = String(ua || "");
    const [name, os] = device(ua);
    let browser = "neznámý prohlížeč";
    for (const [re, label] of BROWSERS) { const m = ua.match(re); if (m) { browser = m[1] ? `${label} ${m[1]}` : label; break; } }
    return { device: name, os, browser };
  }
  window.XDua = { describe };
})();
