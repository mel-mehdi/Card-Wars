"""Builds public/models/ (3D models for the 3D view) from a locally installed copy of the Windows game.

    pip install UnityPy pillow
    python tools/import_models.py ["path/to/Card Wars_Data"] [--only l_]

--only rebuilds just the files whose name starts with that text and leaves the others alone.
Each prefab becomes one standard .glb file with its texture and animations.
index.json maps cards, leaders and arenas to those files.
"""
import io, json, math, multiprocessing, struct, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ONLY = sys.argv[sys.argv.index("--only") + 1] if "--only" in sys.argv else ""
ARGS = [a for a in sys.argv[1:] if a not in ("--only", ONLY)]
GAME = Path(ARGS[0]) if ARGS else ROOT.parent / "Card Wars" / "Card Wars_Data"
OUT = ROOT / "public" / "models"
WORKERS = 3  # each one holds the whole game file in memory
FPS = 15
LANDS = dict(Corn="Corn", Plains="Plain", Swamp="Swamp", Cotton="Cotton", Sand="Sand")
# Menu pieces that live inside a scene: file -> last part of their path. Clips are matched by a word in their name.
PROPS = dict(p_chest="NormalParent/NChest", p_gemchest="PremiumParent/PChest", p_forge="CardCraft/Crafting", p_fuse="CardFuse/Fuse",
             p_gems="ButtonGems/MarketGems/Gems", p_bmo="Menu Main Level/BackgroundBMO")
SEASONAL = {"HalloweenChest", "ChristmasChest"}  # the game shows only one skin at a time
# Animations kept per seated opponent; the rest are never shown.
MOODS = dict(idle="Idle", fidget="Fidget", play="PlayCard", happy="Happy", sad="Sad", defeated="Defeated", rare="PlayRare")
# Pictures for sparks, smoke and flashes, packed into fx.webp in this order, four to a row. A star marks drawings on black.
EFFECTS = ["Smoke_Grey_PNG", "StarBurst1_PNG", "StarBurst2_PNG", "HitImpactA1_PNG", "DamgeHit2_PNG", "Battle_CerebralBloodstorm_PNG", "BurstSparkles2x2_PNG", "Flare0_light",
           "FloopAnimation_Trail_Speedline_TGA", "Swirl_PNG*", "SmokySwirl_PNG", "StarBurst3_PNG", "Glow_ball3_grey_TGA", "Bubbles2x2_PNG", "Battle_Spell_Volcano_Damage2x2_PNG", "CandyGroup2x2_PNG"]


def table(name):
    return json.loads((GAME / "StreamingAssets" / "Blueprints" / f"db_{name}.json").read_text("utf-8-sig"))


# ---- Unity helpers ----
def bits(vec):
    """Unpacks a PackedIntVector-style bit stream."""
    data = int.from_bytes(bytes(vec.m_Data), "little")
    size = vec.m_BitSize or 0
    mask = (1 << size) - 1
    return [(data >> (i * size)) & mask for i in range(vec.m_NumItems)]


def packed_quats(vec):
    data, at, out = int.from_bytes(bytes(vec.m_Data), "little"), 0, []
    for _ in range(vec.m_NumItems):
        flags = (data >> at) & 7; at += 3
        q, total, last = [0.0] * 4, 0.0, flags & 3
        for j in range(4):
            if j == last: continue
            size = 9 if (last + 1) % 4 == j else 10
            q[j] = ((data >> at) & ((1 << size) - 1)) / (0.5 * ((1 << size) - 1)) - 1; at += size
            total += q[j] ** 2
        q[last] = math.sqrt(max(0.0, 1 - total)) * (-1 if flags & 4 else 1)
        out.append(q)
    return out


def packed_skin(c):
    """Bone weights of a compressed mesh: up to three are stored per vertex and the fourth fills the rest."""
    index, joints, weights = iter(bits(c.m_BoneIndices)), [], []
    ji, w = [], []
    for x in bits(c.m_Weights):
        ji.append(next(index)); w.append(x)
        if sum(w) >= 31 or len(w) == 3:
            if sum(w) < 31: ji.append(next(index)); w.append(31 - sum(w))
            joints.append(ji); weights.append(w); ji, w = [], []
    return joints, weights


def comps(v): return [v.x, v.y, v.z, v.w] if hasattr(v, "w") else [v.x, v.y, v.z]


def sample(keys, t):
    """Evaluates (time, value, in slope, out slope) keys with Unity's Hermite interpolation."""
    if t <= keys[0][0]: return keys[0][1]
    for a, b in zip(keys, keys[1:]):
        if t > b[0]: continue
        d = b[0] - a[0]
        if d <= 0: return b[1]
        s = (t - a[0]) / d
        if a[3] is None: return [x + (y - x) * s for x, y in zip(a[1], b[1])]
        h00, h10, h01, h11 = 2 * s**3 - 3 * s**2 + 1, s**3 - 2 * s**2 + s, -2 * s**3 + 3 * s**2, s**3 - s**2
        if any(math.isinf(m) for m in (*a[3], *b[2])): return a[1]
        return [h00 * p + h10 * d * m + h01 * q + h11 * d * n for p, m, q, n in zip(a[1], a[3], b[1], b[2])]
    return keys[-1][1]


def curves(clip):
    """Yields (path, property, keys) for every transform curve in a clip."""
    for attr, prop in (("m_RotationCurves", "rotation"), ("m_PositionCurves", "translation"), ("m_ScaleCurves", "scale")):
        for c in getattr(clip, attr) or []:
            keys = [(k.time, comps(k.value), comps(k.inSlope), comps(k.outSlope)) for k in c.curve.m_Curve]
            if keys: yield c.path, prop, keys
    for c in clip.m_CompressedRotationCurves or []:
        t, times = 0, []
        for step in bits(c.m_Times): t += step; times.append(t * 0.01)
        values = packed_quats(c.m_Values)
        for a, b in zip(values, values[1:]):  # keep neighbours on the same half of the sphere
            if sum(x * y for x, y in zip(a, b)) < 0: b[:] = [-x for x in b]
        keys = [(t, v, None, None) for t, v in zip(times, values)]
        if keys: yield c.m_Path, "rotation", keys


# ---- glTF writer ----
# Unity is left-handed, glTF right-handed: mirror X.
def mirror(prop, v): return [-v[0], v[1], v[2]] if prop == "translation" else [v[0], -v[1], -v[2], v[3]] if prop == "rotation" else list(v)


class Glb:
    def __init__(self, size, sharp=None):
        self.size, self.bin = size, bytearray()
        self.sharp = sharp or {}  # full-size textures by name, for scenes saved with their low_ versions
        self.g = dict(asset=dict(version="2.0"), scene=0, scenes=[dict(nodes=[0])], nodes=[], meshes=[], materials=[], textures=[],
                      images=[], accessors=[], bufferViews=[], skins=[], animations=[], samplers=[dict(magFilter=9729, minFilter=9987)],
                      extensionsUsed=["KHR_materials_unlit", "EXT_texture_webp"])
        self.nodes, self.mats, self.meshes, self.views = {}, {}, {}, {}

    def view(self, data, target=None):
        key = (bytes(data), target)
        if key in self.views: return self.views[key]
        while len(self.bin) % 4: self.bin.append(0)
        v = dict(buffer=0, byteOffset=len(self.bin), byteLength=len(data))
        if target: v["target"] = target
        self.bin += data; self.g["bufferViews"].append(v)
        self.views[key] = len(self.g["bufferViews"]) - 1
        return self.views[key]

    def accessor(self, rows, fmt, kind, target=None, normalized=False, bounds=False):
        flat = [x for r in rows for x in r] if kind != "SCALAR" else rows
        a = dict(bufferView=self.view(struct.pack(f"<{len(flat)}{fmt}", *flat), target), count=len(rows), type=kind,
                 componentType=dict(f=5126, H=5123, I=5125, B=5121, h=5122)[fmt])
        if normalized: a["normalized"] = True
        if bounds:
            cols = list(zip(*rows)) if kind != "SCALAR" else [rows]
            a["min"], a["max"] = [min(c) for c in cols], [max(c) for c in cols]
        self.g["accessors"].append(a)
        return len(self.g["accessors"]) - 1

    def material(self, ptr):
        """Returns (material index, uv scale and offset), or None for materials that cannot be shown."""
        if not ptr.m_PathID: return None
        key = (ptr.assetsfile.name if hasattr(ptr, "assetsfile") else 0, ptr.m_FileID, ptr.m_PathID)
        if key in self.mats: return self.mats[key]
        m, self.mats[key] = ptr.read(), None
        shader = m.m_Shader.read() if m.m_Shader.m_PathID else None
        name = shader.m_ParsedForm.m_Name if shader and getattr(shader, "m_ParsedForm", None) else ""
        texs = dict(m.m_SavedProperties.m_TexEnvs)
        env = texs.get("_MainTex")
        if not env or not env.m_Texture.m_PathID: return None
        from PIL import Image
        tex = env.m_Texture.read()
        full = self.sharp.get(tex.m_Name[4:]) if tex.m_Name.startswith("low_") else None
        img = (full.read() if full else tex).image
        see_through = any(w in name for w in ("Transparent", "Alpha", "Particles", "Cutout"))
        img = img.convert("RGBA" if see_through else "RGB")
        k = self.size / max(img.size)
        if k < 1: img = img.resize((max(1, round(img.width * k)), max(1, round(img.height * k))), Image.LANCZOS)
        buf = io.BytesIO(); img.save(buf, "WEBP", quality=84, method=4)
        g = self.g
        g["images"].append(dict(mimeType="image/webp", bufferView=self.view(buf.getvalue())))
        g["textures"].append(dict(sampler=0, extensions=dict(EXT_texture_webp=dict(source=len(g["images"]) - 1))))
        mat = dict(name=m.m_Name, extensions=dict(KHR_materials_unlit={}),
                   pbrMetallicRoughness=dict(baseColorTexture=dict(index=len(g["textures"]) - 1), metallicFactor=0))
        if see_through: mat["alphaMode"] = "BLEND"
        if "Additive" in name: mat["extras"] = dict(additive=True)
        elif "with Z" in name or "Cutout" in name: mat["extras"] = dict(solid=True)
        g["materials"].append(mat)
        s, o = env.m_Scale, env.m_Offset
        self.mats[key] = (len(g["materials"]) - 1, (s.x, s.y, o.x, o.y))
        return self.mats[key]

    def mesh(self, mesh, mats, skinned):
        from UnityPy.helpers.MeshHelper import MeshHandler
        h = MeshHandler(mesh); h.process()
        if not h.m_Vertices or not h.m_UV0: return None
        uv0 = h.m_UV0
        attrs = dict(POSITION=self.accessor([(-v[0], v[1], v[2]) for v in h.m_Vertices], "f", "VEC3", 34962, bounds=True))
        if skinned:
            packed = getattr(mesh, "m_CompressedMesh", None)
            if packed and packed.m_Weights.m_NumItems: indices, weights = packed_skin(packed)
            else: indices, weights = h.m_BoneIndices, h.m_BoneWeights or [(1.0,)] * len(h.m_Vertices)
            if indices is None: return None
            if len(indices) != len(h.m_Vertices): raise ValueError("bone weights do not match the mesh")
            joints, bytes_ = [], []
            for ji, w in zip(indices, weights):
                ji, w = (tuple(ji) + (0,) * 4)[:4], (tuple(w) + (0.0,) * 4)[:4]
                total = sum(w) or 1
                b = [round(x / total * 255) for x in w]
                b[b.index(max(b))] += 255 - sum(b)
                joints.append([j if x else 0 for j, x in zip(ji, b)]); bytes_.append(b)
            attrs["JOINTS_0"] = self.accessor(joints, "B", "VEC4", 34962)
            attrs["WEIGHTS_0"] = self.accessor(bytes_, "B", "VEC4", 34962, normalized=True)
        prims = []
        for i, tris in enumerate(h.get_triangles()):
            mat = self.material(mats[min(i, len(mats) - 1)]) if mats else None
            if not mat or not tris: continue
            index, (sx, sy, ox, oy) = mat
            uv = self.accessor([(u[0] * sx + ox, 1 - (u[1] * sy + oy)) for u in uv0], "f", "VEC2", 34962)
            flat = [x for a, b, c in tris for x in (a, c, b)]
            prims.append(dict(attributes=dict(attrs, TEXCOORD_0=uv), material=index,
                              indices=self.accessor(flat, "H" if len(h.m_Vertices) < 65536 else "I", "SCALAR", 34963)))
        if not prims: return None
        self.g["meshes"].append(dict(primitives=prims))
        return len(self.g["meshes"]) - 1

    def tree(self, tr, root=False, path=""):
        """Copies a transform hierarchy; returns the node index or None when the branch is switched off."""
        go = tr.m_GameObject.read()
        if not root and (not go.m_IsActive or go.m_Name in SEASONAL): return None
        node = dict(name=go.m_Name); index = len(self.g["nodes"])
        self.g["nodes"].append(node); self.nodes[tr.object_reader.path_id] = index
        for prop, v, rest in (("translation", tr.m_LocalPosition, [0, 0, 0]), ("rotation", tr.m_LocalRotation, [0, 0, 0, 1]), ("scale", tr.m_LocalScale, [1, 1, 1])):
            # The game places prefabs itself, so the root keeps only its size.
            v = rest if root and prop != "scale" else mirror(prop, comps(v))
            if v != rest: node[prop] = v
        for c in go.m_Component:
            o = (c.component if hasattr(c, "component") else c[1]).deref()
            kind = o.type.name
            if kind == "MeshRenderer": r = o.read(); node["_r"] = r if r.m_Enabled else None
            elif kind == "MeshFilter": node["_f"] = o.read()
            elif kind == "SkinnedMeshRenderer": r = o.read(); self.skins.append((node, r)) if r.m_Enabled and r.m_Mesh.m_PathID else None
            elif kind == "Animation": self.players.append((index, tr, o.read()))
        r, f = node.pop("_r", None), node.pop("_f", None)
        if r and f and f.m_Mesh.m_PathID:
            m = self.mesh(f.m_Mesh.read(), r.m_Materials, False)
            if m is not None: node["mesh"] = m
        kids = [k for k in (self.tree(c.read()) for c in tr.m_Children) if k is not None]
        if kids: node["children"] = kids
        return index

    def build(self, tr, want):
        roles = set()
        self.skins, self.players = [], []
        self.tree(tr, True)
        for node, r in self.skins:
            bones = [self.nodes.get(b.m_PathID) for b in r.m_Bones]
            if not bones or None in bones: continue
            mesh = r.m_Mesh.read()
            m = self.mesh(mesh, r.m_Materials, True)
            if m is None: continue
            poses = []
            for p in mesh.m_BindPose:
                rows = [[getattr(p, f"e{i}{j}") for j in range(4)] for i in range(4)]
                for i in range(4):
                    for j in range(4):
                        if (i == 0) != (j == 0): rows[i][j] = -rows[i][j]
                poses.append([rows[i][j] for j in range(4) for i in range(4)])
            self.g["skins"].append(dict(joints=bones, inverseBindMatrices=self.accessor(poses, "f", "MAT4")))
            node["mesh"], node["skin"] = m, len(self.g["skins"]) - 1
        for index, tr, player in self.players:
            for ptr in player.m_Animations or []:
                if not ptr.m_PathID: continue
                clip = ptr.read(); role = want(clip.m_Name)
                if role and role not in roles: roles.add(role); self.animate(tr, clip, role)

    def animate(self, tr, clip, role):
        paths = {"": tr}
        def walk(t, at):
            for c in t.m_Children:
                c = c.read(); p = f"{at}/{c.m_GameObject.read().m_Name}".lstrip("/"); paths.setdefault(p, c); walk(c, p)
        walk(tr, "")
        found = [(p, prop, keys) for p, prop, keys in curves(clip) if p in paths and p != ""]
        if not found: return
        end = max(k[-1][0] for _, _, k in found)
        frames = max(2, round(end * FPS) + 1)
        times, samplers, channels = [end * i / (frames - 1) for i in range(frames)], [], []
        clock = None
        for p, prop, keys in found:
            node = self.nodes.get(paths[p].object_reader.path_id)
            if node is None: continue
            rows = [mirror(prop, sample(keys, t)) for t in times]
            rest = self.g["nodes"][node].get(prop, [0, 0, 0] if prop == "translation" else [0, 0, 0, 1] if prop == "rotation" else [1, 1, 1])
            if prop == "rotation":
                rows = [[x / (math.sqrt(sum(y * y for y in r)) or 1) for x in r] for r in rows]
                for a, b in zip([rest] + rows, rows):
                    if sum(x * y for x, y in zip(a, b)) < 0: b[:] = [-x for x in b]
            tiny = 2e-3 if prop != "translation" else 1e-3
            still = all(abs(x - y) < tiny for r in rows for x, y in zip(r, rows[0]))
            if still and all(abs(x - y) < tiny for x, y in zip(rows[0], rest)) and prop == "scale": continue
            if still: rows, inputs = [rows[0]], self.accessor([0.0], "f", "SCALAR", bounds=True)
            else:
                if clock is None: clock = self.accessor(times, "f", "SCALAR", bounds=True)
                inputs = clock
            if prop == "rotation": out = self.accessor([[max(-32767, min(32767, round(x * 32767))) for x in r] for r in rows], "h", "VEC4", normalized=True)
            else: out = self.accessor(rows, "f", "VEC3")
            samplers.append(dict(input=inputs, output=out))
            channels.append(dict(sampler=len(samplers) - 1, target=dict(node=node, path=prop)))
        if channels: self.g["animations"].append(dict(name=role, samplers=samplers, channels=channels))

    def save(self, path):
        while len(self.bin) % 4: self.bin.append(0)
        g = {k: v for k, v in self.g.items() if v != []}
        g["buffers"] = [dict(byteLength=len(self.bin))]
        text = json.dumps(g, separators=(",", ":"), default=float).encode()
        text += b" " * (-len(text) % 4)
        path.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(self.bin)) + struct.pack("<I4s", len(text), b"JSON") + text
                         + struct.pack("<I4s", len(self.bin), b"BIN\0") + self.bin)


# ---- what to export ----
def jobs():
    """Every file to write as {file: (prefab, texture size, animation rule)} plus the index."""
    files, index = {}, dict(cards={}, leaders={}, arenas={}, lands={})
    for c in table("Creatures") + table("Buildings"):
        name = c["ObjectName"]; key = f"c_{name.lower()}"
        files[key] = (name, 512, "creature"); index["cards"][c["ID"]] = key
    people = {c["ID"]: c for c in table("Characters")}
    leaders = {l["ID"]: l for l in table("Leaders")}
    quests = [q for q in table("Quest") if q["QuestType"] == "main" and int(q["QuestID"]) <= 1000]
    num = lambda v: float(v or 0)
    for leader in sorted({q["LeaderID"] for q in quests}):
        p = people.get(leaders[leader]["CharacterID"])
        if not p: continue
        key = f"l_{p['Prefab'].lower()}"
        files[key] = (p["Prefab"], 512, {p[v]: k for k, v in MOODS.items() if p.get(v)})
        index["leaders"][leader] = dict(file=key, chair=p["UseChair"] == "True", x=num(p["CharacterOffsetX"]), y=num(p["CharacterOffsetY"]),
                                        chairX=num(p["ChairOffsetX"]), chairY=num(p["ChairOffsetY"]))
    for q in quests:
        parts = [q["LevelPrefab"], q["TablePrefab"], q["ChairPrefab"]]
        for p in parts: files[f"a_{p.lower()}"] = (p, 1024, "scene")
        index["arenas"][q["LevelPrefab"]] = [f"a_{p.lower()}" for p in parts]
    for land, prefab in LANDS.items():
        index["lands"][land] = [f"g_{prefab.lower()}{i}" for i in range(1, 5)]
        for i in range(1, 5): files[f"g_{prefab.lower()}{i}"] = (f"Land_{prefab}{i}", 512, "scene")
    for key, tail in PROPS.items(): files[key] = (tail, 512, "prop")
    files["m_map"] = ("QuestMap_Main", 2048, "scene")
    files["a_board"] = ("GameBoard", 512, "scene")
    return files, index


def effects(env, cell=256):
    from PIL import Image
    found = {o.peek_name(): o for o in env.objects if o.type.name == "Texture2D" and o.peek_name().startswith("FX_")}
    sheet = Image.new("RGBA", (cell * 4, cell * 4))
    for i, name in enumerate(EFFECTS):
        img = found[f"FX_{name.rstrip('*')}"].read().image.convert("RGBA").resize((cell - 8, cell - 8), Image.LANCZOS)
        if name.endswith("*"): img.putalpha(img.convert("L").point(lambda v: min(255, v * 2)))
        sheet.paste(img, (i % 4 * cell + 4, i // 4 * cell + 4))
    sheet.save(OUT / "fx.webp", "WEBP", quality=88, method=5)


def work(part):
    import UnityPy
    files, _ = jobs()
    mine = [f for f in sorted(files) if f.startswith(ONLY)][part::WORKERS]
    env, roots = UnityPy.load(str(GAME / "data.unity3d")), {}
    wanted = {files[f][0].lower() for f in mine}
    tails = {files[f][0].split("/")[-1]: files[f][0] for f in mine if "/" in files[f][0]}
    sharp = {}
    for o in env.objects:
        if tails and o.type.name == "Texture2D":
            name = o.peek_name()
            if not name.startswith("low_") and o.assets_file.name == "resources.assets" or name not in sharp: sharp[name] = o
        if o.type.name != "Transform": continue
        t = o.read()
        name = t.m_GameObject.read().m_Name
        if not t.m_Father.m_PathID:
            if name.lower() in wanted: roots.setdefault(name.lower(), t)
        elif name in tails:
            at, up = name, t
            while up.m_Father.m_PathID and at.count("/") < tails[name].count("/"): up = up.m_Father.read(); at = f"{up.m_GameObject.read().m_Name}/{at}"
            if at == tails[name]: roots.setdefault(at.lower(), t)
    problems = []
    if part == 0:
        try: effects(env)
        except Exception as e: problems.append(f"effects: {type(e).__name__} {e}")
    for f in mine:
        prefab, size, rule = files[f]
        tr = roots.get(prefab.lower())
        if not tr: problems.append(f"{prefab}: not found"); continue
        if rule == "creature": want = lambda n: "intro" if n.lower().endswith("intro") else "idle" if n.lower().endswith("idle") else None
        elif rule == "scene": want = lambda n: "loop"
        elif rule == "prop": want = lambda n: "open" if "open" in n.lower() else "idle" if any(w in n.lower() for w in ("idle", "loop", "craft")) else None
        else: want = rule.get
        glb = Glb(size, sharp)
        try:
            glb.build(tr, want)
            if not glb.g["meshes"]: raise ValueError("nothing to show")
            glb.save(OUT / f"{f}.glb")
        except Exception as e: problems.append(f"{prefab}: {type(e).__name__} {e}")
    return problems


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob(f"{ONLY}*.glb"): old.unlink()
    files, index = jobs()
    with multiprocessing.Pool(WORKERS) as pool: problems = sum(pool.map(work, range(WORKERS), chunksize=1), [])
    (OUT / "index.json").write_text(json.dumps(index, separators=(",", ":")), "utf-8")
    done = list(OUT.glob("*.glb"))
    print(f"{len(done)} of {len(files)} models, {sum(f.stat().st_size for f in done) / 1e6:.1f} MB written to {OUT}")
    for p in problems: print("  skipped", p)


if __name__ == "__main__": main()
