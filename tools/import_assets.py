"""Builds public/game/ from a locally installed copy of the Windows game.

    pip install UnityPy pillow
    python tools/import_assets.py ["path/to/Card Wars_Data"]

Nothing from the original game is stored in this repository's source: card
data, text and art are read from the copy on this machine.
"""
import html, json, re, struct, sys
from pathlib import Path

import UnityPy
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
GAME = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parent / "Card Wars" / "Card Wars_Data"
OUT = ROOT / "public" / "game"
CARD_ATLASES = ["CardArtAtlas", "CardArtAtlas02"]
ATLASES = CARD_ATLASES + ["CharacterIconAtlas", "CharacterIconAtlas02", "GUIAtlas", "GUIAtlas_2",
                          "LandscapeAtlas", "BattleRingAtlas", "CardFrameAtlas", "BannersAtlas"]
# Interface sprites the web version draws. Keep in sync with sprite names used in src/.
UI = """Landscape_Corn1 Landscape_Cotton1 Landscape_Plains1 Landscape_Sand1 Landscape_Swamp1 BattleRing_Outline
Ring_Bar_ATK Ring_Bar_DEF CardBack Frame_White Frame_Colorless Frame_Gold Frame_Obsidian Frame_Halloween Frame_Christmas
Frame_FC UI_CornIcon UI_PlainsIcon UI_SwampIcon UI_CottonIcon UI_SandIcon UI_ColorlessIcon Combat_Icon_ATK Combat_Icon_DEF
UI_Star_Full UI_Star_Empty UI_Coin_Icon UI_Gem_Icon UI_MagicPoints Heart Win_Banner2 WinBanner_Text LoseBanner_Straight
Undefended Prize_Chest_Gold Prize_Chest_Gems""".split()
PAGE = 2048


def table(name):
    return json.loads((GAME / "StreamingAssets" / "Blueprints" / f"db_{name}.json").read_text("utf-8-sig"))


def num(v, default=0):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    return int(f) if f == int(f) else round(f, 4)


def pack(images):
    """Shelf-packs sprites into as few pages as possible; returns their positions."""
    pages, where, x, y, shelf = [], {}, 0, PAGE, 0
    for name, img in sorted(images.items(), key=lambda kv: (-kv[1].height, kv[0])):
        w, h = img.size
        if x + w > PAGE: x, y, shelf = 0, y + shelf, 0
        if not pages or y + h > PAGE:
            pages.append(Image.new("RGBA", (PAGE, PAGE))); x = y = shelf = 0
        pages[-1].paste(img, (x, y))
        where[name] = [len(pages) - 1, x, y, w, h]
        x += w + 2; shelf = max(shelf, h + 2)
    for old in OUT.glob("*.webp"): old.unlink()
    for i, page in enumerate(pages):
        used = max(r[2] + r[4] for r in where.values() if r[0] == i)
        page.crop((0, 0, PAGE, used)).save(OUT / f"art{i}.webp", quality=88, method=4)
    return [f"art{i}" for i in range(len(pages))], where


class Reader:
    """Minimal reader for serialized NGUI UIAtlas components."""
    def __init__(self, data): self.d, self.p = data, 0
    def _u(self, fmt, n):
        v = struct.unpack_from(fmt, self.d, self.p)[0]; self.p += n; return v
    def i(self): return self._u("<i", 4)
    def f(self): return self._u("<f", 4)
    def ptr(self): return self.i(), self._u("<q", 8)
    def s(self):
        n = self.i()
        if not 0 <= n < 256: raise ValueError("bad string")
        v = self.d[self.p:self.p + n].decode(); self.p += (n + 3) // 4 * 4; return v


def read_atlases(env):
    scripts = {(o.assets_file.name, o.path_id): o.read().m_ClassName for o in env.objects if o.type.name == "MonoScript"}
    found = {}
    for o in env.objects:
        if o.type.name != "MonoBehaviour": continue
        af, r = o.assets_file, Reader(o.get_raw_data())
        go = r.ptr(); r.i(); script = r.ptr()
        owner = af.name if script[0] == 0 else af.externals[script[0] - 1].name
        if scripts.get((owner.split("/")[-1], script[1])) != "UIAtlas": continue
        name = af.objects[go[1]].read().m_Name
        if name not in ATLASES: continue
        r.s(); r.ptr(); sprites = []
        for _ in range(r.i()):
            n = r.s(); rect = [r.f() for _ in range(4)]
            for _ in range(4): r.f()
            r.i()
            for _ in range(4): r.f()
            sprites.append((n, rect))
        found[name] = (r.i(), sprites)  # 0 = pixels from top-left, 1 = UVs from bottom-left
    return found


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    env = UnityPy.load(str(GAME / "data.unity3d"))

    text, images = {}, {}
    for o in env.objects:
        if o.type.name == "TextAsset" and o.peek_name() in ("EN_Descriptions", "EN_Names", "EN_Menu", "EN_Scenes"):
            for k, v in re.findall(r'<entry name="([^"]+)">(.*?)</entry>', o.read().m_Script, re.S):
                text[k] = re.sub(r"\s+", " ", html.unescape(html.unescape(v))).strip()
        elif o.type.name == "Texture2D" and o.peek_name() in ATLASES:
            images[o.peek_name()] = o.read().image.convert("RGBA")
    t = lambda key: text.get(key, key.lstrip("!"))

    rects = read_atlases(env)
    pool = {}
    for name in ATLASES:
        img, (uv, items) = images[name], rects[name]
        W, H = img.size
        for n, (x, y, w, h) in items:
            if uv: x, y, w, h = x * W, (1 - y - h) * H, w * W, h * H
            pool.setdefault(n, (img, tuple(round(v) for v in (x, y, x + w, y + h))))

    fill = lambda s, a, b: s.replace("<val1>", str(a)).replace("<val2>", str(b))
    cards = []
    for kind, tab in (("creature", "Creatures"), ("building", "Buildings"), ("spell", "Spells")):
        for c in table(tab):
            v1, v2 = num(c["val1"]), num(c["val2"])
            card = dict(id=c["ID"], name=t(c["Name"]), type=kind, faction=c["Faction"], rarity=num(c["Rarity"], 1),
                        quality=c["Quality"], cost=num(c["Cost"]), script=c["ScriptName"], v1=v1, v2=v2,
                        desc=fill(t(c["Desc"]), v1, v2), art=c["SpriteName"], sale=num(c["BaseSalePrice"]))
            if kind == "creature":
                card.update(atk=num(c["ATK"]), def_=num(c["DEF"]), floop=num(c["FloopCost"]))
                card["def"] = card.pop("def_")
            cards.append(card)

    schemes = {s["LvUpSchemeID"]: num(s["LvIndex"]) for s in table("LvUpScheme")}
    leaders = []
    for l in table("Leaders"):
        v1, v2 = num(l["Val1"]), num(l["Val2"])
        leaders.append(dict(
            id=l["ID"], name=t(l["Name"]), desc=fill(t(l["Desc"]), v1, v2), hp=num(l["BaseHP"]), script=l["ScriptName"],
            cooldown=num(l["Cooldown"]), v1=v1, v2=v2, faction=l["forFaction"] or None,
            cardType=l["forCardType"].lower() or None, art=l["SpriteNameHero"], xp=schemes.get(l["LvUpSchemeID"], 100),
            startLevel=num(l["StartLevel"], 1) or 1, fc=l["FCWorld"] == "1",
            ring=[num(l[k]) for k in ("Ring_P1_HitAreaRange", "Ring_P1_CritAreaRange", "Ring_P2_HitAreaRange",
                                      "Ring_P2_CritAreaRange", "TimeFor1SpinMin", "TimeFor1SpinMax", "CritDamageMod")]))

    decks, cur = {}, None  # continuation rows leave DeckID blank
    for row in table("Decks"):
        if row["DeckID"]: cur = decks.setdefault(row["DeckID"], dict(lands=[], cards={}))
        if row["Landscapes"]: cur["lands"].append(row["Landscapes"])
        if row["Cards"]: cur["cards"][row["Cards"]] = cur["cards"].get(row["Cards"], 0) + 1

    drops = {d["DropProfileID"]: d for d in table("DropProfile")}
    series = lambda d, key: [num(d[f"{key}{i}"]) for i in range(1, 9)]
    quests, used = [], {"PlayerDeck1"}
    for q in table("Quest"):
        if q["QuestType"] != "main" or int(q["QuestID"]) > 1000: continue
        used.add(q["Deck"]); d = drops[q["DropProfileID"]]
        quests.append(dict(
            id=int(q["QuestID"]), leader=q["LeaderID"], level=num(q["LeaderLevel"]), deck=q["Deck"], place=q["LevelPrefab"],
            placeName=t(q["LevelName"]), xp=[num(q["MinXP"]), num(q["MaxXP"])], coins=[num(q["MinCoins"]), num(q["MaxCoins"])],
            spin=num(q["SpinFactor"], 1), ring=[num(q[k]) for k in ("P1_HitAreaMod", "P1_CritAreaMod", "P2_HitAreaMod", "P2_CritAreaMod")],
            award=q["LeaderAwarded"] or None, reshuffle=q["AIReshuffle"] == "True", maxDrops=num(q["MaxLootDrops"]),
            conditions=[q[f"Condition{i}"] for i in (1, 2, 3) if q[f"Condition{i}"]],
            drops=[q[f"CardDrop{i}"] for i in range(1, 9) if q[f"CardDrop{i}"]],
            dropChance=series(d, "ChestDropPercentage"), dropWeight=series(d, "CardWeight")))

    conditions = {}
    for c in table("QuestConditions"):
        rule = {k[0].lower() + k[1:]: num(c[k], None) for k in (
            "MaxTurns", "MinCreaturesDefeated", "MaxActionPointsPerCard", "MaxActionPointsTotal", "MaxHPLost",
            "MaxNumCreaturesLost", "MinLandscapesUsed", "MaxDeckCost", "MaxFloopsUsed") if c[k] != ""}
        for k in ("AllowedTypes", "AllowedFactions"):
            if c[k]: rule[k[0].lower() + k[1:]] = [x.strip().lower() if k == "AllowedTypes" else x.strip() for x in c[k].split(",")]
        conditions[c["ID"]] = dict(desc=t(c["Description"]), **rule)

    known = {c["id"] for c in cards} | {l["id"] for l in leaders}
    chests = {k: {g["CardID"]: num(g[f"{k}ChestWeight"]) for g in table("GachaWeights")
                  if g["CardID"] in known and num(g[f"{k}ChestWeight"]) > 0} for k in ("Normal", "Premium")}
    recipes = [dict(card=f["Card_ID"], quest=num(f["Quest_Unlock"]), cost=num(f["Cost"]),
                    parts=[[f[f"C{i}_Name"], num(f[f"C{i}_Count"])] for i in range(1, 6) if f[f"C{i}_Name"]])
               for f in table("Fusion") if f["Card_ID"] in known]

    needed = {c["art"] for c in cards} | {l["art"] for l in leaders} | set(UI)
    missing = sorted(needed - pool.keys())
    atlases, sprites = pack({n: pool[n][0].crop(pool[n][1]) for n in needed & pool.keys()})
    data = dict(atlases=atlases, sprites=sprites, cards=cards, leaders=leaders, quests=sorted(quests, key=lambda q: q["id"]),
                decks={k: v for k, v in decks.items() if k in used}, conditions=conditions, chests=chests, recipes=recipes,
                costs={c["CostID"]: num(c["Cost"]) for c in table("Cost")}, deckSize=[num(r["DeckMaxSize"]) for r in table("RankUp")],
                params={p["ID"]: num(p["Value"], p["Value"]) for p in table("Parameters")})
    (OUT / "data.json").write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), "utf-8")
    print(f"{len(cards)} cards, {len(leaders)} leaders, {len(quests)} quests, {len(recipes)} recipes; missing art: {missing or 'none'}")
    print(f"{sum(f.stat().st_size for f in OUT.iterdir()) / 1e6:.1f} MB written to {OUT}")


main()
