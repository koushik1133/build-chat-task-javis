/**
 * The stylesheet, inlined in every page. Values that come from the site are only ever hex colours from the validated
 * palette and entries from the font, shape and spacing tables. Only the blocks a page uses are included.
 */
import { TONES, type SectionType, type SiteSpec } from "../spec";
import { ensureContrast, fontStacks, FONT_PAIRINGS, mix, SHAPE_RADII, SPACING_SCALE, type FontPairingId, type Palette } from "../theme";
import { toneColors } from "./tones";

/** Display faces differ a lot in how large they look at the same size. */
const DISPLAY_SCALE: Record<FontPairingId, number> = {
  "cormorant-jost": 1.16, "playfair-karla": 0.98, "barlow-condensed": 1.2, "lexend-source": 0.92, "source-serif": 1, "newsreader-inter": 1.06,
  archivo: 0.96, "oswald-inter": 1.08, "space-dm": 0.96, "marcellus-mulish": 1.02, manrope: 0.95, "syne-inter": 0.92,
};

function vars(p: Palette): string {
  const bg = p.background;
  return [
    `--bg:${bg}`, `--surface:${p.surface}`, `--text:${p.text}`, `--muted:${p.muted}`, `--primary:${p.primary}`, `--on-primary:${p.onPrimary}`,
    `--link:${p.link}`, `--accent:${p.accent}`, `--on-accent:${p.onAccent}`, `--border:${p.border}`,
    `--wash:${mix(bg, p.primary, 0.1)}`, `--wash2:${mix(bg, p.accent, 0.24)}`, `--line:${mix(bg, p.text, 0.24)}`,
    `--field:${ensureContrast(p.border, [bg, p.surface], 3)}`, `--star:${ensureContrast(p.accent, [bg, p.surface], 3)}`,
  ].join(";");
}

export function themeCss(spec: SiteSpec): string {
  const b = spec.brand;
  const stacks = fontStacks(b.fonts);
  const r = SHAPE_RADII[b.shape];
  const tones = TONES.map((t) => `.t-${t}{${vars(toneColors(b.palette, t))}}`).join("");
  return `:root{color-scheme:${b.mode};${vars(b.palette)};--fd:${stacks.display};--fb:${stacks.body};--dw:${FONT_PAIRINGS[b.fonts].displayWeight};--fs:${DISPLAY_SCALE[b.fonts]};--rb:${r.button}px;--rc:${r.card}px;--space:${SPACING_SCALE[b.spacing]}}${tones}`;
}

const BASE = `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:400 1.0625rem/1.65 var(--fb);overflow-x:clip;overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
h1,h2,h3,h4{font-family:var(--fd);font-weight:var(--dw);line-height:1.1;margin:0;text-wrap:balance}
h1{font-size:calc(clamp(2.3rem,1.45rem + 4.2vw,4.75rem)*var(--fs));letter-spacing:-.018em;line-height:1.02}
h1.short{font-size:calc(clamp(2.8rem,1.4rem + 6.4vw,6.5rem)*var(--fs))}
h1.long{font-size:calc(clamp(2rem,1.5rem + 2.4vw,3.3rem)*var(--fs));line-height:1.12}
h2{font-size:calc(clamp(1.85rem,1.35rem + 2.1vw,3rem)*var(--fs));letter-spacing:-.01em}
h3{font-size:calc(1.28rem*var(--fs));line-height:1.22}
h4{font-size:calc(1.1rem*var(--fs))}
p{margin:0 0 .9em}p:last-child{margin-bottom:0}
ul,ol{list-style:none;margin:0;padding:0}
dl,dd,figure,blockquote{margin:0}
img{max-width:100%;height:auto;display:block}
a{color:var(--link);text-underline-offset:.2em}
:focus-visible{outline:3px solid var(--link);outline-offset:3px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.skip{position:absolute;inset-inline-start:1rem;top:-10rem;z-index:50;background:var(--text);color:var(--bg);padding:.7rem 1rem;border-radius:8px}
.skip:focus{top:1rem}
.ic{width:1.1em;height:1.1em;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;flex:none}
.wrap{width:calc(100% - 2.5rem);max-width:72rem;margin-inline:auto}
.wrap.narrow{max-width:46rem}
.sec{background:var(--bg);color:var(--text);padding-block:var(--space);position:relative;scroll-margin-top:6.5rem}
.sec:not(.sec-hero).t-default+.sec.t-default,.sec:not(.sec-hero).t-surface+.sec.t-surface{padding-top:0}
.eyebrow{font:600 .76rem/1.4 var(--fb);letter-spacing:.16em;text-transform:uppercase;color:var(--link);margin-bottom:1rem}
.lede{font-size:clamp(1.08rem,1rem + .35vw,1.28rem);color:var(--muted);max-width:36em;margin-top:1.1rem}
.head{margin-bottom:clamp(1.8rem,4vw,3rem);max-width:44rem}
.head .eyebrow{margin-bottom:.7rem}
.center{text-align:center}
.center .head,.center .lede,.hd-center .has-head>.head{margin-inline:auto;text-align:center}
.center .actions{justify-content:center}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:.55em;min-height:3rem;padding:.8em 1.6em;border:1.5px solid transparent;border-radius:var(--rb);font:600 1rem/1.2 var(--fb);text-decoration:none;text-align:center;cursor:pointer;transition:transform .18s ease,filter .18s ease,box-shadow .18s ease}
.btn-solid{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
.btn-ghost{background:transparent;border-color:var(--field);color:var(--text)}
.btn:hover{transform:translateY(-2px);filter:brightness(1.07)}
.actions{display:flex;flex-wrap:wrap;gap:.8rem;margin-top:1.9rem}
.more{display:inline-flex;align-items:center;gap:.45em;min-height:2.75rem;font-weight:600;text-decoration:none;white-space:nowrap}
.more .ic{transition:transform .18s ease}.more:hover .ic{transform:translateX(4px)}
.meta{display:flex;flex-wrap:wrap;align-items:center;gap:.4em;font-size:.84rem;font-weight:500;letter-spacing:.02em;color:var(--muted);margin:0}
.price{font-weight:700;white-space:nowrap}
.fine{font-size:.85rem;color:var(--muted);margin-top:1.5rem}
.stars{color:var(--star);letter-spacing:.12em;white-space:nowrap}.stars span{opacity:.25}
.badge{display:inline-grid;place-items:center;width:3.1rem;height:3.1rem;border-radius:min(var(--rc),50%);background:var(--wash);color:var(--link);margin-bottom:1rem}
.badge .ic{width:1.5rem;height:1.5rem}
.grid-3{display:grid;gap:clamp(1.25rem,3vw,2.25rem);grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr))}
.cards{display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr))}
.cards.n2,.cards.n4{grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr))}
.cards>li:only-child{max-width:34rem}
.hd-center .cards>li:only-child{margin-inline:auto;width:100%}
.card{display:flex;flex-direction:column;overflow:hidden;background:var(--surface);border:1px solid var(--border);border-radius:var(--rc);transition:transform .22s ease,box-shadow .22s ease}
.card:hover{transform:translateY(-4px);box-shadow:0 22px 40px -28px rgba(0,0,0,.45)}
.card-body{display:flex;flex-direction:column;gap:.6rem;flex:1;padding:clamp(1.2rem,2.5vw,1.6rem)}
.card-body p{margin:0;color:var(--muted)}
.card-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.5rem 1rem;margin-top:auto;padding-top:.6rem}
.card-img{position:relative}
.card-img>img,.card-img>.tile{width:100%;aspect-ratio:3/2;object-fit:cover}
.card-img.short>img,.card-img.short>.tile{aspect-ratio:2/1}
.tile{display:grid;place-items:center;overflow:hidden;aspect-ratio:3/2;background:var(--wash)}
.tile span{display:grid;place-items:center;width:4.25rem;height:4.25rem;border-radius:50%;background:var(--bg);color:var(--link);font:var(--dw) 1.4rem/1 var(--fd)}
.tile-0{background:radial-gradient(circle at 82% 12%,var(--wash2) 0 30%,transparent 30.5%),radial-gradient(circle at 10% 100%,var(--wash2) 0 18%,transparent 18.5%),var(--wash)}
.tile-1{background:repeating-linear-gradient(135deg,var(--wash) 0 16px,var(--wash2) 16px 32px)}
.tile-2{background:radial-gradient(circle at 50% 125%,var(--wash2) 0 62%,transparent 62.5%),var(--wash)}
.tile-3{background:linear-gradient(155deg,var(--wash2),var(--wash) 70%)}
.art{position:relative;overflow:hidden;aspect-ratio:4/5;border-radius:var(--rc)}
.art>svg,.art>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.orn-arches .art{border-radius:999px 999px var(--rc) var(--rc)}
.a1f{fill:var(--primary)}.a2f{fill:var(--accent)}.a3f{fill:var(--wash)}.a4f{fill:var(--line)}.a0f{fill:var(--on-primary)}
.a4s{fill:none;stroke:var(--line);stroke-width:1.5}.a0s{fill:none;stroke:var(--on-primary);stroke-width:1.5;opacity:.55}.a2s{fill:none;stroke:var(--accent);stroke-width:3}
.o10{opacity:.1}.o30{opacity:.3}.o60{opacity:.6}.o90{opacity:.92}
.mono{font:var(--dw) 82px var(--fd);fill:var(--on-primary);text-anchor:middle;letter-spacing:.02em}.mono-s{font-size:66px}
.orn-frame .mono{fill:var(--on-accent)}
.leader{flex:1;min-width:1.25rem;border-bottom:2px dotted var(--line);transform:translateY(-.3em)}
.scroll-x{position:relative;overflow-x:auto}

.top{position:sticky;top:0;z-index:20;background:var(--bg);background:color-mix(in srgb,var(--bg) 90%,transparent);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);border-bottom:1px solid var(--border)}
.top .wrap{display:flex;flex-wrap:wrap;align-items:center;column-gap:1.75rem;padding-block:.65rem}
.brand{display:flex;flex:1 1 0;align-items:center;gap:.65rem;min-width:0;min-height:2.75rem;font:var(--dw) calc(1.3rem*var(--fs))/1.15 var(--fd);color:var(--text);text-decoration:none}
.brand img{max-height:2.4rem;width:auto;max-width:9rem;object-fit:contain}
.brand span{overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.nav{order:3;display:flex;gap:1.5rem;width:100%;overflow-x:auto;white-space:nowrap;scrollbar-width:none}
.nav a{display:inline-flex;align-items:center;min-height:2.5rem;font-size:.93rem;font-weight:500;color:var(--muted);text-decoration:none;border-bottom:2px solid transparent}
.nav a:hover{color:var(--text);border-bottom-color:var(--primary)}
.top .btn{min-height:2.6rem;padding:.55em 1.15em;font-size:.9rem}
@media(max-width:30rem){.top .btn{padding:.5em .8em;font-size:.76rem!important;letter-spacing:.02em!important}.brand{font-size:calc(1.12rem*var(--fs))}}
@media(min-width:58rem){.brand{flex:1 1 auto}.nav{order:0;width:auto;overflow:visible}}

.foot{padding-block:clamp(3rem,6vw,4.5rem) 2rem;background:var(--bg);color:var(--text)}
.foot-grid{display:grid;gap:2rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr))}
.foot h2{font-size:calc(1.6rem*var(--fs))}
.foot h3{font:600 .74rem var(--fb);letter-spacing:.16em;text-transform:uppercase;color:var(--muted);margin-bottom:.9rem}
.foot p{color:var(--muted);overflow-wrap:anywhere}
.foot li a,.foot p a{display:inline-flex;min-height:2rem;align-items:center;color:var(--text);text-decoration:none;overflow-wrap:anywhere}
.foot li a:hover,.foot p a:hover{text-decoration:underline}
.foot-end{margin-top:2.5rem;padding-top:1.25rem;border-top:1px solid var(--border);font-size:.85rem;color:var(--muted)}
.social{display:flex;flex-wrap:wrap;gap:0 1.25rem;margin-top:1rem}
.social a{display:inline-flex;min-height:2.5rem;align-items:center;font-weight:600}

@media(min-width:60rem){
.hd-aside .wrap.has-head{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2.4fr);column-gap:3.5rem;align-content:start;align-items:start}
.hd-aside .has-head>*{grid-column:2}
.hd-aside .has-head>.head{grid-column:1;grid-row:1/span 6;position:sticky;top:7rem}
.hd-aside .has-head>.head h2{font-size:calc(2.1rem*var(--fs))}
.hd-aside .has-head>.cards{grid-template-columns:repeat(auto-fit,minmax(min(100%,13.5rem),1fr))}
.hd-aside .has-head>.grid-3,.hd-aside .has-head>.quotes{grid-template-columns:repeat(auto-fit,minmax(min(100%,12.5rem),1fr))}
.hd-aside .story{grid-template-columns:1fr;gap:2rem}.hd-aside .story-img>img,.hd-aside .story-img>.tile{aspect-ratio:21/10}
}
.hd-center .has-head>.actions,.hd-center .has-head>.more{justify-content:center;width:100%}

@media(prefers-reduced-motion:no-preference){
html{scroll-behavior:smooth}
.sec-hero .wrap{animation:rise .7s cubic-bezier(.2,.7,.2,1) both}
@keyframes rise{from{opacity:0;transform:translateY(18px)}}
@supports (animation-timeline:view()){
.sec:not(.sec-hero)>.wrap>:not(.head){animation:reveal linear both;animation-timeline:view();animation-range:entry 0% entry 28%}
@keyframes reveal{from{opacity:.25;transform:translateY(26px)}}
}
}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important}}
@media print{.top,.skip,.form{display:none}*{animation:none!important}}
`;

const PAGES = `
.page{display:none}.page.home,.page:target{display:block}.page{scroll-margin-top:8rem}
.page:has(:target){display:block}
main:has(.page:not(.home):target,.page:not(.home) :target) .page.home{display:none}
`;

const HERO = `
.sec-hero{padding-block:clamp(2.75rem,7vw,6.5rem)}
.sec-hero h1+.lede{margin-top:1.4rem}
.proof{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem .7rem;margin-top:1.6rem;font-size:.95rem;color:var(--muted)}
.proof strong{color:var(--text)}
.hero-split{display:grid;gap:2.75rem;align-items:center}
.hero-art{width:100%;max-width:29rem;margin-inline:auto;aspect-ratio:1}
@media(min-width:56rem){.hero-split{grid-template-columns:minmax(0,1.15fr) minmax(0,.85fr);gap:4.5rem}.hero-art{aspect-ratio:4/5;max-height:40rem}}

.hero-center{max-width:54rem;text-align:center}
.hero-center .lede{margin-inline:auto}.hero-center .actions,.hero-center .proof{justify-content:center}
.hero-band{margin-top:clamp(2.5rem,5vw,4rem)}
.hero-band.photo img{width:100%;aspect-ratio:16/7;object-fit:cover;border-radius:var(--rc)}
.hero-band.drawn .art{aspect-ratio:16/7;border-radius:var(--rc)}
.picks{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr))}
.pick>*{display:flex;flex-direction:column;gap:.5rem;height:100%;min-height:11.5rem;padding:1.4rem;border-radius:var(--rc);background:var(--surface);color:var(--text);border:1px solid var(--border);text-decoration:none;transition:transform .22s ease}
.pick>a:hover{transform:translateY(-6px)}
.pick strong{margin-top:auto;font:var(--dw) calc(1.3rem*var(--fs))/1.2 var(--fd)}
.pick small{font-size:.85rem;opacity:.85}.pick .ic{align-self:flex-end}
.pick-n{font-size:.8rem;font-weight:700;letter-spacing:.14em}
.pick-0>*{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
.pick-1>*{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.pick-3>*{background:var(--wash)}

h1.giant{font-size:calc(clamp(2.7rem,1rem + 7.6vw,7.25rem)*var(--fs));line-height:.98;max-width:13em;letter-spacing:-.03em}
h1.giant.long{font-size:calc(clamp(2.2rem,1.2rem + 4vw,4.5rem)*var(--fs));line-height:1.06}
.ed-row{display:grid;gap:2.5rem;margin-top:clamp(2rem,4vw,3.5rem);padding-top:2rem;border-top:1px solid var(--line)}
.ed-intro .lede{margin-top:0}
.ed-index a{display:flex;align-items:center;gap:1.1rem;min-height:3.75rem;border-bottom:1px solid var(--border);color:var(--text);text-decoration:none;font:var(--dw) calc(1.25rem*var(--fs))/1.2 var(--fd)}
.ed-index a span{font:700 .75rem var(--fb);letter-spacing:.12em;color:var(--link)}
.ed-index .ic{margin-inline-start:auto;transition:transform .18s ease}.ed-index a:hover .ic{transform:translateX(5px)}
.ed-mark .art{aspect-ratio:16/10}
.ed-photo{margin-top:2.5rem}.ed-photo img{width:100%;aspect-ratio:21/9;object-fit:cover;border-radius:var(--rc)}
@media(min-width:56rem){.ed-row{grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:5rem}}

.sec-hero.v-cover{display:flex;align-items:flex-end;min-height:min(46rem,86vh);overflow:hidden;padding-bottom:clamp(2rem,5vw,3.5rem)}
.cover-art{position:absolute;inset:0;width:100%;height:100%;aspect-ratio:auto;border-radius:0!important;opacity:.13}
.cover-img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.scrim{position:absolute;inset:0;background:linear-gradient(to top,rgba(0,0,0,.86),rgba(0,0,0,.42))}
.sec-hero.has-photo{--text:#ffffff;--muted:#e9e7e4;--link:#ffffff;--border:#ffffff44;--field:#ffffffaa;color:#fff}
.cover-body{position:relative;z-index:1}
.cover-body h1{max-width:14em}
.facts{display:flex;flex-wrap:wrap;gap:1.25rem 3rem;margin-top:clamp(2.5rem,6vw,4.5rem);padding-top:1.5rem;border-top:1px solid var(--line)}
.facts li{max-width:22rem}.facts span{display:block;font-size:.7rem;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--muted)}
.facts a{color:var(--text)}.facts b{font-weight:500}
@media(max-width:55.99rem){.cover-art .mono{display:none}}
@media(min-width:56rem){.cover-art{inset-inline-start:auto;width:42%;opacity:1;-webkit-mask-image:linear-gradient(to right,transparent,#000 22%);mask-image:linear-gradient(to right,transparent,#000 22%)}.cover-art~.cover-body h1,.cover-art~.cover-body .lede{max-width:min(38rem,56vw)}.cover-art~.cover-body h1{font-size:calc(clamp(2.6rem,1rem + 4.4vw,5rem)*var(--fs))}}

.bc{display:grid;gap:2.5rem;align-items:center}
.bc-card{padding:clamp(1.3rem,3vw,2rem);background:var(--surface);border:1px solid var(--border);border-top:5px solid var(--primary);border-radius:var(--rc);box-shadow:0 30px 60px -38px rgba(0,0,0,.5)}
.bc-card>img{width:100%;aspect-ratio:3/2;object-fit:cover;border-radius:calc(var(--rc)/2);margin-bottom:1.25rem}
.bc-card h3{margin-bottom:.5rem}
.mini-hours div{display:flex;justify-content:space-between;gap:1rem;padding:.55rem 0;border-bottom:1px dashed var(--line);font-size:.97rem}
.mini-hours dd{font-weight:700;text-align:end}
.bc-rows{margin-top:1rem}
.bc-rows li{display:flex;align-items:center;gap:.75rem;min-height:2.6rem;overflow-wrap:anywhere}
.bc-rows .ic{color:var(--link);width:1.25rem;height:1.25rem}
.bc-rows a{color:var(--text);text-decoration:none;font-weight:600}
.bc-cta{margin-top:1.25rem}.bc-cta .btn{width:100%}
.bc-art{aspect-ratio:16/10;border-radius:calc(var(--rc)/2)!important}
.bc-note{margin-top:1rem;text-align:center;font-weight:600}
@media(min-width:56rem){.bc{grid-template-columns:minmax(0,1.3fr) minmax(0,.85fr);gap:4.5rem}}
`;

const ABOUT = `
.about-split{display:grid;gap:2.5rem;align-items:center}
.about-visual .art{max-width:26rem;margin-inline:auto;aspect-ratio:1}
.about-copy .head{margin-bottom:1.5rem}
@media(min-width:56rem){.about-split{grid-template-columns:minmax(0,.85fr) minmax(0,1.15fr);gap:5rem}.about-visual .art{aspect-ratio:4/5}}
.about-cols{display:grid;gap:1.75rem;align-items:start}
.about-cols .head{margin:0}
.cols{columns:2 17rem;column-gap:2.75rem}
.about-cols>.points{grid-column:1/-1}
@media(min-width:56rem){.about-cols{grid-template-columns:minmax(0,1fr) minmax(0,1.9fr);gap:4.5rem}}
.statement{max-width:62rem}
.statement h2.big{font-size:calc(clamp(1.9rem,1.1rem + 3.3vw,3.9rem)*var(--fs));line-height:1.14;max-width:20em}
.statement-rest{max-width:34rem;margin-top:1.75rem;color:var(--muted);font-size:1.1rem}
.hd-center .statement{text-align:center}.hd-center .statement h2.big,.hd-center .statement-rest{margin-inline:auto}.hd-center .statement .actions{justify-content:center}
.points{margin-top:1.75rem;display:grid;column-gap:2rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr))}
.points li{display:flex;flex-direction:column;gap:.2rem;padding:1rem 0;border-top:1px solid var(--line);text-align:start}
.points li>span{color:var(--muted);font-size:.95rem}
.when{font-size:.75rem!important;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--link)!important;margin-bottom:.3rem}
.prose .head{margin-bottom:1.5rem}.prose img{width:100%;border-radius:var(--rc);margin-bottom:1.75rem}
`;

const TIMELINE = `
.timeline li{position:relative;display:block;padding:0 0 2.25rem 3.5rem}
.timeline li::before{content:"";position:absolute;inset-inline-start:1.05rem;top:2.4rem;bottom:.2rem;width:2px;background:var(--line)}
.timeline li:last-child{padding-bottom:0}.timeline li:last-child::before{display:none}
.timeline li:not(:has(.step-n))::after{content:"";position:absolute;inset-inline-start:.7rem;top:.35rem;width:.85rem;height:.85rem;border-radius:50%;background:var(--primary)}
.timeline li:not(:has(.step-n))::before{top:1.6rem}
.timeline .step-n{position:absolute;inset-inline-start:0;top:-.15rem;display:grid;place-items:center;width:2.25rem;height:2.25rem;border-radius:50%;background:var(--primary);color:var(--on-primary);font-weight:700;font-size:.95rem}
.timeline h3{margin-bottom:.35rem}.timeline p{color:var(--muted)}
`;

const FEATURES = `
.icon-grid li{padding-top:1.5rem;border-top:2px solid var(--text)}
.icon-grid img,.bento img{width:100%;aspect-ratio:3/2;object-fit:cover;border-radius:var(--rc);margin-bottom:1rem}
.icon-grid h3,.bento h3{margin-bottom:.45rem}.icon-grid p,.bento p{color:var(--muted)}
.checks li{display:flex;gap:1.1rem;padding:1.35rem 0;border-bottom:1px solid var(--line)}
.checks li:first-child{padding-top:0}
.checks>li>.ic{width:2.1rem;height:2.1rem;padding:.4rem;border-radius:50%;background:var(--primary);color:var(--on-primary);stroke-width:2.4}
.checks h3{margin-bottom:.3rem}.checks p{color:var(--muted)}
.bento{display:grid;gap:1rem}
.bento li{padding:clamp(1.4rem,3vw,2rem);border-radius:var(--rc);background:var(--surface);border:1px solid var(--border)}
.bento .b0{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
.bento .b0 p{color:var(--on-primary)}.bento .b0 .badge{background:var(--on-primary);color:var(--primary)}
.bento .b3{background:var(--wash)}
@media(min-width:44rem){.bento{grid-template-columns:repeat(6,1fr)}.bento li{grid-column:span 2}.bento .b0{grid-column:span 4}.bento li:nth-child(5n+1):last-child{grid-column:1/-1}}
`;

const STEPS = `
.step-nums li{padding-top:1.25rem;border-top:1px solid var(--line)}
.step-nums .step-n{display:block;margin-bottom:1.1rem;font:var(--dw) calc(3.75rem*var(--fs))/1 var(--fd);color:var(--link)}
.step-nums h3,.step-cards h3{margin-bottom:.45rem}.step-nums p,.step-cards p{color:var(--muted)}
.step-cards li{padding:1.75rem;border-radius:var(--rc);background:var(--surface);border:1px solid var(--border)}
.step-cards .step-n{display:grid;place-items:center;width:2.75rem;height:2.75rem;margin-bottom:1.5rem;border-radius:50%;background:var(--primary);color:var(--on-primary);font-weight:700}
`;

const STATS = `
.stat-list{display:grid;gap:2.25rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,11rem),1fr));text-align:center}
.stat-list>div{display:flex;flex-direction:column-reverse;justify-content:flex-end;gap:.4rem}
.stat-list dd{font:var(--dw) calc(clamp(2.6rem,1.5rem + 3.5vw,4.5rem)*var(--fs))/1 var(--fd)}
.stat-list dt{color:var(--muted)}
.stats-inline{display:grid;gap:2rem;align-items:center}
@media(min-width:56rem){.stats-inline{grid-template-columns:1fr 1.4fr}.stats-inline .head{margin:0}}
`;

const FAQ = `
.faq details{border-bottom:1px solid var(--line)}.faq details:first-child{border-top:1px solid var(--line)}
.faq summary{display:flex;align-items:center;justify-content:space-between;gap:1.25rem;min-height:4rem;padding:.75rem 0;list-style:none;cursor:pointer;font:var(--dw) calc(1.18rem*var(--fs))/1.3 var(--fd)}
.faq summary::-webkit-details-marker{display:none}
.faq summary span::after{content:"+";font:400 1.6rem/1 var(--fb);color:var(--link)}
.faq details[open] summary span::after{content:"\\2212"}
.faq details>div{padding-bottom:1.35rem;color:var(--muted)}
.faq-cols{display:grid;gap:2rem 3.5rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,19rem),1fr))}
.faq-cols>div{padding-top:1.25rem;border-top:1px solid var(--line)}
.faq-cols dt{font:var(--dw) calc(1.18rem*var(--fs))/1.3 var(--fd);margin-bottom:.6rem}.faq-cols dd{color:var(--muted)}
`;

const CTA = `
.cta .lede{margin-top:.9rem}.cta .actions{margin:0}
.cta-banner{display:flex;flex-direction:column;align-items:center;gap:2rem;text-align:center}
.cta-banner .lede{margin-inline:auto}.cta-banner h2{font-size:calc(clamp(2.1rem,1.4rem + 3vw,4rem)*var(--fs))}
.cta-split{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:2rem}
.cta-boxed{display:flex;flex-direction:column;align-items:center;gap:2rem;padding:clamp(2rem,6vw,4.5rem);text-align:center;background:var(--surface);border:1px solid var(--line);border-radius:var(--rc)}
.cta-boxed .lede{margin-inline:auto}
`;

const GALLERY = `
.gallery-x figure,.mosaic figure,.gal-grid figure,.strip figure{position:relative;height:100%;overflow:hidden;border-radius:var(--rc)}
.mosaic figure>*:first-child,.gal-grid figure>*:first-child,.strip figure>*:first-child{width:100%;height:100%;object-fit:cover}
.mosaic figcaption,.gal-grid figcaption,.strip figcaption{position:absolute;inset:auto 0 0;padding:2rem 1rem .8rem;background:linear-gradient(transparent,rgba(0,0,0,.78));color:#fff;font-weight:600;font-size:.92rem}
figcaption span{display:block;font-weight:400;opacity:.85}
.mosaic{display:grid;gap:.8rem;grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-rows:11rem;grid-auto-flow:dense}
.mosaic>li,.gal-grid>li{min-width:0}
.mosaic .g0{grid-column:span 2;grid-row:span 2}.mosaic .g3{grid-column:span 2}
@media(min-width:48rem){.mosaic{grid-template-columns:repeat(4,minmax(0,1fr));grid-auto-rows:13rem}}
.gal-grid{display:grid;gap:.8rem;grid-template-columns:repeat(auto-fill,minmax(min(100%,15rem),1fr));grid-auto-rows:15rem}
.strip{display:flex;gap:1rem;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:.9rem}
.strip li{flex:0 0 min(78%,21rem);min-width:0;height:26rem;scroll-snap-align:start}
`;

const ROWS = `
.pl-top{display:flex;align-items:baseline;gap:.75rem}
.num-rows>li{display:grid;grid-template-columns:auto minmax(0,1fr);gap:.6rem 1.5rem;align-items:baseline;padding:1.9rem 0;border-top:1px solid var(--line)}
.num-rows>li:last-child{border-bottom:1px solid var(--line)}
.num-rows .num{font:var(--dw) calc(2.4rem*var(--fs))/1 var(--fd);color:var(--link)}
.num-rows>li>div,.num-rows>li>.more{grid-column:2}
.num-rows p{color:var(--muted)}.num-rows .meta{margin-top:.5rem;color:var(--text)}
@media(min-width:56rem){.num-rows>li{grid-template-columns:4.5rem minmax(0,1fr) minmax(0,1.35fr) 8.5rem}.num-rows>li>div,.num-rows>li>.more{grid-column:auto}.num-rows>li>.more{justify-self:end}.hd-aside .num-rows>li{grid-template-columns:3.5rem minmax(0,1fr) minmax(0,1fr);row-gap:.2rem}.hd-aside .num-rows>li>.more{grid-column:3;justify-self:start}}
.alt-rows>li{display:grid;gap:1.5rem;align-items:center;margin-bottom:clamp(2.75rem,6vw,5rem)}
.alt-rows>li:last-child{margin-bottom:0}
.alt-visual>img,.alt-visual>.tile{width:100%;aspect-ratio:7/5;object-fit:cover;border-radius:var(--rc)}
.alt-copy h3{font-size:calc(clamp(1.5rem,1.1rem + 1.6vw,2.3rem)*var(--fs));margin:.35rem 0 .8rem}.alt-copy p{color:var(--muted)}
.alt-foot{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1.75rem;margin-top:1.25rem;font-size:1.15rem}
@media(min-width:48rem){.alt-rows>li{grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:clamp(2rem,5vw,4.5rem)}.alt-rows>li:nth-child(even) .alt-visual{order:2}}
`;

const SERVICES = `
.price-list{display:grid;gap:2rem 4.5rem}
.price-list:not(.two){max-width:50rem}
.hd-center .price-list:not(.two){margin-inline:auto;width:100%}
@media(min-width:56rem){.price-list.two{grid-template-columns:1fr 1fr}}
.price-list h3{font-size:calc(1.35rem*var(--fs))}
.price-list .price{font:var(--dw) calc(1.3rem*var(--fs)) var(--fd)}
.price-list p{margin:.3rem 0 0;color:var(--muted);max-width:34em}
.pl-foot{display:flex;flex-wrap:wrap;align-items:center;gap:0 1.4rem;margin-top:.15rem}
.cards .card>img{width:100%;aspect-ratio:3/2;object-fit:cover}
.card-foot .price{font-size:1.2rem}
`;

const MENU = `
.menu-two{columns:2 22rem;column-gap:5rem}
.course{break-inside:avoid;margin-bottom:3rem}
.course h3{margin-bottom:1.5rem;padding-bottom:.9rem;border-bottom:1px solid var(--line);color:var(--link);text-align:center;font-size:calc(1.6rem*var(--fs))}
.course li{margin-bottom:1.35rem}
.course h4{font-size:calc(1.14rem*var(--fs))}
.course p{margin:.25rem 0 0;color:var(--muted);font-size:.97rem}
.course .price{font-weight:600}
.tags{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem}
.tag{padding:.05rem .6rem;border:1px solid var(--line);border-radius:99px;font-size:.72rem;font-weight:600;text-transform:capitalize}
.tags small{font-size:.78rem;text-transform:capitalize}
.menu-cards{display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,19rem),1fr))}
.menu-cards .course{margin:0;padding:clamp(1.4rem,3vw,2rem);background:var(--surface);border:1px solid var(--border);border-radius:var(--rc)}
.menu-board{max-width:54rem;margin-inline:auto;width:100%;padding:clamp(1.5rem,5vw,4rem);background:var(--bg);color:var(--text);border:8px double var(--line);border-radius:var(--rc)}
.menu-board h3{text-transform:uppercase;letter-spacing:.12em;font-size:calc(1.9rem*var(--fs))}
.menu-board h4,.menu-board .price{font-size:calc(1.3rem*var(--fs))}
.menu-board .course:last-child,.menu-two .course:last-child{margin-bottom:0}
`;

const PRODUCTS = `
.prod-grid{display:grid;gap:2rem 1.25rem;grid-template-columns:repeat(auto-fill,minmax(min(100%,15.5rem),1fr))}
.product{display:flex;flex-direction:column}
.product-img{position:relative;overflow:hidden;border-radius:var(--rc);background:var(--surface)}
.product-img>img,.product-img>.tile{width:100%;aspect-ratio:1;object-fit:cover;transition:transform .5s ease}
.product:hover .product-img>img{transform:scale(1.04)}
.flag{position:absolute;inset:.75rem auto auto .75rem;padding:.2rem .7rem;background:var(--text);color:var(--bg);border-radius:var(--rb);font-size:.75rem;font-weight:700}
.product-body{display:flex;flex-direction:column;flex:1;gap:.35rem;padding-top:.9rem}
.product-body h3{font-size:calc(1.08rem*var(--fs))}.product-body p{color:var(--muted)}
.product-body .card-foot{padding-top:0}
.spot{display:grid;gap:2rem}
.spot-main{display:flex;flex-direction:column}
.big h3{font-size:calc(1.9rem*var(--fs))}
.spot-rest{display:grid;gap:2rem 1.25rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,11rem),1fr));align-content:start}
@media(min-width:56rem){.spot{grid-template-columns:minmax(0,1.05fr) minmax(0,1fr);gap:1.75rem}.spot-rest{grid-template-columns:1fr 1fr}}
.prod-rows>li{display:grid;grid-template-columns:5rem minmax(0,1fr) auto auto;gap:.5rem 1.5rem;align-items:center;padding:1.1rem 0;border-top:1px solid var(--line)}
.thumb>img,.thumb>.tile{width:5rem;aspect-ratio:1;object-fit:cover;border-radius:calc(var(--rc)/2)}.thumb .tile span{width:3rem;height:3rem;font-size:1rem}
.prod-rows p{margin:0;color:var(--muted);font-size:.95rem}
@media(max-width:40rem){.prod-rows>li{grid-template-columns:5rem minmax(0,1fr)}.prod-rows>li>.price,.prod-rows>li>.more{grid-column:2}}
`;

const PLANS = `
.tiers{display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr));align-items:stretch}
.tiers>li:only-child{max-width:28rem}.hd-center .tiers>li:only-child{margin-inline:auto;width:100%}
.tier{display:flex;flex-direction:column;gap:1rem;padding:clamp(1.6rem,3vw,2.25rem);background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:var(--rc)}
.tier.featured{border-color:var(--primary);box-shadow:0 30px 50px -35px rgba(0,0,0,.6)}
.tier>p{margin:0;color:var(--muted)}.tier .btn{margin-top:auto}
.plan-price{display:flex;flex-wrap:wrap;align-items:baseline;gap:.5rem;margin:0}
.plan-price strong{font:var(--dw) calc(2.75rem*var(--fs))/1 var(--fd);color:var(--text)}.plan-price span{color:var(--muted);font-size:.92rem}
.perks li{display:flex;gap:.65rem;align-items:flex-start;padding:.4rem 0}.perks .ic{margin-top:.28em;color:var(--link);stroke-width:2.4}
.plan-rows>li{display:grid;gap:1rem 2.5rem;align-items:center;margin-bottom:1rem;padding:clamp(1.4rem,3vw,2rem);background:var(--surface);border:1px solid var(--border);border-radius:var(--rc)}
.plan-rows p{margin:.35rem 0 0;color:var(--muted)}
.plan-rows .perks{display:flex;flex-wrap:wrap;gap:0 1.25rem;margin-top:.5rem}
@media(min-width:48rem){.plan-rows>li{grid-template-columns:minmax(0,1fr) auto auto}}
.compare{width:100%;min-width:34rem;border-collapse:collapse}
.compare th,.compare td{padding:1rem;border-bottom:1px solid var(--line);text-align:center;vertical-align:bottom}
.compare tbody th{text-align:start;font-weight:500}
.compare .plan-name{display:block;font:var(--dw) calc(1.2rem*var(--fs)) var(--fd);margin-bottom:.4rem}
.compare .plan-price{justify-content:center}.compare .plan-price strong{font-size:calc(2rem*var(--fs))}
.compare td .ic{color:var(--link);stroke-width:2.6;width:1.4rem;height:1.4rem}
.compare tfoot td{border:0}
`;

const CLASSES = `
.tt-day{display:grid;gap:.75rem 2rem;padding:1.5rem 0;border-top:2px solid var(--text)}
.tt-day h3{font-size:calc(1.35rem*var(--fs))}
.tt-day li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:.1rem 1.25rem;align-items:center;padding:.55rem 0;border-bottom:1px solid var(--border)}
.tt-day li:last-child{border-bottom:0}
.tt-day .time{grid-column:1/-1;font-size:.9rem;font-weight:600;color:var(--link)}
.tt-day .price{font-weight:500;color:var(--muted)}
@media(min-width:40rem){.tt-day li{grid-template-columns:11rem minmax(0,1fr) 5rem 5.5rem}.tt-day .time{grid-column:auto}}
@media(min-width:56rem){.tt-day{grid-template-columns:13rem minmax(0,1fr)}}
.day-cols{display:grid;gap:1.25rem .9rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,11.25rem),1fr))}
.day h3{padding-bottom:.7rem;border-bottom:4px solid var(--primary);font-size:calc(1.02rem*var(--fs))}
.day li>*{display:flex;flex-direction:column;gap:.2rem;margin-top:.7rem;padding:1rem;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:var(--rc);text-decoration:none;transition:border-color .18s ease,transform .18s ease}
.day li>a:hover{border-color:var(--primary);transform:translateY(-2px)}
.day .time{font-size:.8rem;font-weight:700;color:var(--link)}.day small{color:var(--muted)}
`;

const EVENTS = `
.date{display:flex;flex-direction:column;align-items:center;justify-content:center;flex:none;width:4.75rem;min-height:4.75rem;padding:.5rem;border-radius:min(var(--rc),18px);background:var(--primary);color:var(--on-primary);line-height:1.1}
.date strong{font:var(--dw) calc(2rem*var(--fs))/1 var(--fd)}.date span{font-size:.72rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase}
.ev-list>li{display:grid;grid-template-columns:auto minmax(0,1fr);gap:.5rem 1.5rem;align-items:center;padding:1.5rem 0;border-top:1px solid var(--line)}
.ev-list>li:last-child{border-bottom:1px solid var(--line)}
.ev-list p{margin:.3rem 0 0;color:var(--muted)}.ev-list .meta{color:var(--link)}
.ev-list>li>.more{grid-column:2}
@media(min-width:56rem){.ev-list>li{grid-template-columns:auto minmax(0,1fr) auto;gap:2rem}.ev-list>li>.more{grid-column:auto}}
.card-img>.date{position:absolute;inset:auto auto .9rem .9rem;width:4.25rem;min-height:4.25rem}
.ev-feature{display:grid;gap:2rem}
.ev-main{display:grid;overflow:hidden;background:var(--bg);border:1px solid var(--line);border-radius:var(--rc)}
.ev-main .card-img>*{height:100%;aspect-ratio:16/10}
.ev-main-body{display:flex;flex-wrap:wrap;gap:1.25rem;align-content:center;padding:clamp(1.5rem,4vw,3rem)}
.ev-main-body>div:last-child{flex:1 1 14rem}
.ev-main-body h3{margin:.5rem 0 .75rem;font-size:calc(clamp(1.7rem,1.2rem + 2vw,2.8rem)*var(--fs))}
.ev-main-body p{color:var(--muted)}.ev-main-body .btn{margin-top:.75rem}
@media(min-width:56rem){.ev-main{grid-template-columns:minmax(0,1.05fr) minmax(0,1fr)}.ev-main .card-img>*{aspect-ratio:auto;min-height:24rem}}
`;

const CAUSES = `
.progress{margin-top:.5rem}
.bar{height:.7rem;overflow:hidden;border-radius:99px;background:var(--wash2);box-shadow:inset 0 0 0 1px var(--border)}
.bar span{display:block;height:100%;border-radius:99px;background:var(--primary)}
.progress p{margin:.65rem 0 0;color:var(--muted)}.progress strong{color:var(--text);font:var(--dw) calc(1.5rem*var(--fs)) var(--fd)}
.card .btn{align-self:flex-start;margin-top:auto}
.story{display:grid;gap:2.25rem;align-items:center}
.story-img>img,.story-img>.tile{width:100%;aspect-ratio:5/4;object-fit:cover;border-radius:var(--rc)}
.story-copy h3{font-size:calc(clamp(1.8rem,1.2rem + 2.2vw,3rem)*var(--fs));margin-bottom:1rem}
.story-copy>p{color:var(--muted);font-size:1.15rem}
.story-copy .progress{margin:1.75rem 0}.story-copy .progress strong{font-size:calc(2.3rem*var(--fs))}
.story+.cause-rows{margin-top:2.5rem}
@media(min-width:56rem){.story{grid-template-columns:minmax(0,1.05fr) minmax(0,1fr);gap:4rem}}
.cause-rows>li{display:grid;gap:1rem 2.5rem;align-items:center;padding:1.6rem 0;border-top:1px solid var(--line)}
.cause-rows p{margin:.3rem 0 0;color:var(--muted)}
@media(min-width:56rem){.cause-rows>li{grid-template-columns:minmax(0,1.5fr) minmax(0,1fr) auto}}
`;

const COURSES = `.course-cards .card{border-top:6px solid var(--primary)}.course-cards .card:nth-child(3n+2){border-top-color:var(--accent)}`;

const JOBS = `
.job-list>li{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.75rem 1.5rem;padding:1.35rem 0;border-top:1px solid var(--line)}
.job-list>li:last-child{border-bottom:1px solid var(--line)}
`;

const REVIEWS = `
.quotes{display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr))}
.quote{display:flex;flex-direction:column;gap:1rem;padding:clamp(1.5rem,3vw,2rem);background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:var(--rc)}
.quote blockquote{font-size:1.08rem}
.quote figcaption{margin-top:auto;font-weight:700;font-size:.95rem}
.wall{columns:3 17rem;column-gap:1.25rem}
.wall.few{columns:2 17rem}
.wall .quote{display:flex;break-inside:avoid;margin-bottom:1.25rem}
.average{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1rem;margin:0 0 2rem;color:var(--muted)}
.average strong{font:var(--dw) calc(3rem*var(--fs))/1 var(--fd);color:var(--text)}
.spot-quote .quote{padding:0;background:none;border:0;align-items:center}
.spot-quote blockquote{font:var(--dw) calc(clamp(1.5rem,1.05rem + 1.9vw,2.6rem)*var(--fs))/1.34 var(--fd);text-wrap:balance}
.spot-quote figcaption{letter-spacing:.14em;text-transform:uppercase;font-size:.8rem;color:var(--muted)}
.spot-quote .stars{font-size:1.25rem}
.center .average{justify-content:center;margin:2rem 0 .5rem}.center .average strong{font-size:1.4rem}
`;

const TEAM = `
.portraits{display:grid;gap:2rem 1.25rem;grid-template-columns:repeat(auto-fit,minmax(8.5rem,13rem));text-align:center}
.hd-center .portraits{justify-content:center}
.portraits li>img,.portraits li>.tile{width:100%;max-width:11rem;aspect-ratio:1;object-fit:cover;border-radius:50%;margin:0 auto 1rem}
.orn-arches .portraits li>img,.orn-arches .portraits li>.tile{aspect-ratio:4/5;border-radius:999px 999px var(--rc) var(--rc)}
.portraits h3{font-size:calc(1.08rem*var(--fs))}.portraits p{margin:.2rem 0 0;color:var(--muted);font-size:.93rem}
.team-list>li{display:flex;align-items:baseline;gap:1rem;padding:1.1rem 0;border-bottom:1px solid var(--border)}
.team-list p{margin:0;color:var(--muted);text-align:end}
`;

const CONTACT = `
.form{display:grid;gap:1.1rem;text-align:start}
.field{display:grid;gap:.4rem}
.field label{font-weight:600;font-size:.9rem}.field small{font-weight:400;color:var(--muted)}
.form input,.form textarea{width:100%;font:inherit;padding:.8rem .95rem;background:var(--bg);color:var(--text);border:1.5px solid var(--field);border-radius:min(var(--rc),.7rem)}
.form textarea{resize:vertical}
.form input:focus-visible,.form textarea:focus-visible{outline-offset:1px;border-color:var(--link)}
.form .btn{justify-self:start}
.hp{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.details li{display:flex;gap:1.1rem;align-items:flex-start;padding:1.1rem 0;border-bottom:1px solid var(--line);text-align:start;overflow-wrap:anywhere}
.details li>div{min-width:0}
.details .ic{width:1.4rem;height:1.4rem;margin-top:.2rem;color:var(--link)}
.details span{display:block;font-size:.7rem;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--muted)}
.details a{display:inline-block;min-height:1.8rem;color:var(--text);font-weight:600;text-decoration:none}.details a:hover{text-decoration:underline}
.details p{margin:0;font-weight:600}
.c-split{display:grid;gap:2.5rem;align-items:start}
.c-split .head{margin-bottom:1.5rem}
.c-form-box{padding:clamp(1.4rem,4vw,2.5rem);background:var(--surface);border:1px solid var(--border);border-radius:var(--rc)}
@media(min-width:56rem){.c-split{grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);gap:5rem}}
.sec.c-field{background:radial-gradient(circle at 8% 0,var(--wash2),transparent 42%),radial-gradient(circle at 100% 100%,var(--wash),transparent 55%),var(--bg)}
.c-card{display:grid;overflow:hidden;background:var(--surface);border:1px solid var(--border);border-radius:var(--rc);box-shadow:0 40px 70px -50px rgba(0,0,0,.55)}
.c-card-copy,.c-card-form{padding:clamp(1.5rem,5vw,3.5rem)}
.c-card-copy .head{margin-bottom:1.5rem}
@media(min-width:56rem){.c-card{grid-template-columns:minmax(0,1fr) minmax(0,1.1fr)}.c-card-form{border-inline-start:1px solid var(--border)}}
.c-stacked .form{margin-inline:auto;max-width:34rem}
.c-stacked .form .btn{justify-self:stretch}
.c-stacked .details{display:flex;flex-wrap:wrap;justify-content:center;gap:0 3rem;margin-top:2.5rem}
.c-stacked .details li{border:0}
.c-stacked .social{justify-content:center}
@media(max-width:36rem){.c-stacked .details{flex-direction:column;align-items:center}}
.form+.actions{margin-top:1.25rem}
`;

const VISIT = `
.visit-cards{display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr))}
.visit-cards h3{margin-bottom:.4rem}.visit-cards .badge{margin-bottom:.25rem}
.visit-cards .btn{align-self:flex-start;margin-top:.75rem}
.visit-cards a:not(.btn){color:var(--text);font-weight:600;overflow-wrap:anywhere}
.hours>div{display:flex;justify-content:space-between;gap:1.25rem;padding:.75rem 0;border-bottom:1px solid var(--line);text-align:start}
.hours dd{font-weight:700;text-align:end}
.visit-cards .hours>div{padding:.45rem 0;font-size:.95rem}
.visit-table{display:grid;gap:2.5rem;text-align:start}
.visit-table h3{margin-bottom:1rem}
.addr{font:var(--dw) calc(1.55rem*var(--fs))/1.35 var(--fd)}
.places{margin-bottom:1rem;color:var(--muted)}
.visit-where p a{color:var(--text);font-weight:600;overflow-wrap:anywhere}
.visit-where .btn{margin:.25rem 0 1.25rem}
@media(min-width:48rem){.visit-table{grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:4rem}}
`;

/** What makes each kind of business read differently, beyond its palette and layouts. */
const DIRECTIONS: Record<SiteSpec["brand"]["artDirection"], string> = {
  salon: `.ad-salon .eyebrow{font:italic 500 1.2rem/1.3 var(--fd);letter-spacing:.02em;text-transform:none}.ad-salon .btn{font-size:.82rem;letter-spacing:.14em;text-transform:uppercase}.ad-salon h1,.ad-salon h2{letter-spacing:0}.ad-salon .brand{font-style:italic}`,
  restaurant: `.ad-restaurant .eyebrow{display:flex;align-items:center;gap:.9rem;letter-spacing:.3em}.ad-restaurant .eyebrow::after{content:"";width:3.5rem;height:1px;background:var(--link)}.ad-restaurant .has-head>.head .eyebrow{justify-content:center}.ad-restaurant .has-head>.head h2::after,.ad-restaurant .statement h2::after{content:"\\25C6";display:block;margin-top:.8rem;font-size:.8rem;color:var(--link)}.ad-restaurant .nav a{letter-spacing:.14em;text-transform:uppercase;font-size:.78rem}`,
  trades: `.ad-trades .top{border-top:6px solid var(--accent)}.ad-trades .eyebrow{display:inline-block;padding:.3rem .75rem;background:var(--accent);color:var(--on-accent)}.ad-trades .has-head>.head h2::after{content:"";display:block;width:4.5rem;height:7px;margin-top:.8rem;background:var(--accent)}.ad-trades .brand{text-transform:uppercase}`,
  education: `.ad-education .eyebrow{display:inline-block;padding:.35rem .95rem;border-radius:99px;background:var(--wash2);color:var(--text);letter-spacing:.06em}.ad-education .nav a{font-weight:600}`,
  nonprofit: `.ad-nonprofit h1{font-style:normal}.ad-nonprofit .eyebrow{letter-spacing:.06em;font-size:.86rem}.ad-nonprofit h1.giant{text-decoration:underline;text-decoration-color:var(--wash2);text-decoration-thickness:.16em;text-underline-offset:-.02em;text-decoration-skip-ink:none}`,
  consultant: `.ad-consultant h1,.ad-consultant h2{font-weight:500}.ad-consultant .sec:not(.sec-hero).t-default>.wrap{padding-top:2.5rem;border-top:1px solid var(--line)}.ad-consultant .eyebrow{letter-spacing:.24em}`,
  retail: `.ad-retail h1,.ad-retail h2{letter-spacing:-.035em}.ad-retail .brand{text-transform:uppercase;letter-spacing:.04em}.ad-retail .head h2{text-transform:none}`,
  fitness: `.ad-fitness h1{line-height:1.02}.ad-fitness .eyebrow{color:var(--link);letter-spacing:.3em}.ad-fitness .btn{letter-spacing:.08em;text-transform:uppercase}.ad-fitness .brand{text-transform:uppercase;letter-spacing:.06em}.ad-fitness .has-head>.head h2{display:inline-block;padding-bottom:.3rem;border-bottom:6px solid var(--primary)}.ad-fitness .hd-center .has-head>.head{text-align:center}`,
  events: `.ad-events .eyebrow{display:inline-block;padding:.35rem .9rem;border-radius:99px;background:var(--accent);color:var(--on-accent);transform:rotate(-1.5deg)}.ad-events h1{line-height:.98;letter-spacing:-.04em}`,
  stays: `.ad-stays .eyebrow{letter-spacing:.34em}.ad-stays .btn{letter-spacing:.1em;text-transform:uppercase;font-size:.85rem}.ad-stays .brand{letter-spacing:.08em}`,
  health: `.ad-health .eyebrow{letter-spacing:.08em}.ad-health .card{border-color:transparent;box-shadow:0 18px 44px -34px rgba(0,0,0,.5)}.ad-health .t-surface .card{background:var(--surface)}`,
  creative: `.ad-creative h1{letter-spacing:-.04em}.ad-creative h1.giant{text-transform:lowercase}.ad-creative .top{border-bottom:2px solid var(--text)}.ad-creative .ed-row{border-top:2px solid var(--text)}.ad-creative .eyebrow{letter-spacing:.04em;text-transform:lowercase;font-size:.95rem}`,
  general: ``,
};

const UPPERCASE_FONTS: readonly FontPairingId[] = ["barlow-condensed", "oswald-inter"];

const BY_SECTION: Record<SectionType, string[]> = {
  hero: [HERO], about: [ABOUT], text: [ABOUT], features: [ABOUT, FEATURES], steps: [STEPS], stats: [STATS], faq: [FAQ], cta: [CTA], gallery: [GALLERY],
  services: [ROWS, SERVICES], menu: [ROWS, MENU], products: [PRODUCTS], plans: [PLANS], classes: [CLASSES], events: [EVENTS], courses: [ROWS, COURSES],
  causes: [CAUSES], stays: [ROWS], jobs: [JOBS], reviews: [REVIEWS], team: [TEAM], contact: [CONTACT], visit: [VISIT],
};

export function stylesheet(spec: SiteSpec, used: Iterable<string>, multiPage: boolean): string {
  const blocks = new Set<string>([BASE]);
  for (const type of used) for (const block of BY_SECTION[type as SectionType] ?? []) blocks.add(block);
  const sections = spec.pages.flatMap((p) => p.sections);
  if (sections.some((s) => (s.type === "steps" || s.type === "about") && s.variant === "timeline")) blocks.add(TIMELINE);
  if (multiPage) blocks.add(PAGES);
  if (UPPERCASE_FONTS.includes(spec.brand.fonts)) blocks.add(`h1,h2,.brand,.date strong{text-transform:uppercase;letter-spacing:.005em}`);
  blocks.add(DIRECTIONS[spec.brand.artDirection]);
  return themeCss(spec) + [...blocks].join("").replace(/\n+/g, "\n");
}
