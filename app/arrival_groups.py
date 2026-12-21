"""Portuguese single-product filters for comparable Brazilian listings."""
import re

from .apparel import garment

PACK = re.compile(r'\b(?:kit|kits?|conj(?:unto|untinho)?|jogo|combo|pack|lote|dupla|duo|trio|pacote|pares|par de|atacado|duzia|multipack|sortid[ao]s?|leve \d|compre \d|varios tamanhos|cartela|refil|reposicao|amostra|brinde)s?\b|\b0*(?:[2-9]|\d{2,})\s*(?:pecas?|pcs?|unid(?:ades?)?|und?s?|pares|unidades?|rolos?|kits?|x\s+un|potes?|cabides?|panos?|fronhas?|copos?|toalhas?|discos?|sacos?|folhas?|grampos?|formas?|tampas?|caixas?|adesivos?|ganchos?)\b|\d\s*/\s*\d+\s*/\s*\d|\b\d+\s*(?:ou|a)\s*\d+ (?:andares|unidades|metros)\b|\+ *(?!size\b|plus\b|\d{2}\b)\w')
SEASONAL = re.compile(r'\b(?:natal(?:ina|ino)?|natalin[oa]s?|papai noel|christmas|reveillon|halloween|ano novo|pisca pisca|carnaval|pascoa|festa junina|copa do mundo|black friday|formatura)\b')
MIX = re.compile(r'\b(?:[1-9]|10)\s*(?:ou|/)\s*(?:[2-9]|10|12)\b|\b\d+(?:cm|m|ml|l|kg|g)\s*[/,]\s*\d+(?:cm|m|ml|l|kg|g)\b|\b(?:[2-9]|[1-9][0-9]+)\s*(?:camisas|calcas|blusas|camisetas|shorts|vestidos|bermudas|unidades|regatas|meias|cuecas|pares|lencois|panos|blusinhas|calcinhas|jogos|tacas|fitas|caixas|pecas|bolsas|rolo|almofadas|pacotes)\b|^\s*[2-9]\s*x\s*(?:[a-z]|$)|\b(?:p/m/g|jogo de|sortido|reais a partir)\b')
NEG = re.compile(r'\b(?:cachorro|pet|gato|boneca|brinquedo|arquivo digital|lembrancinha|barbie|bebe reborn|infantil|menina|menino|kids|bebe|crianca)s?\b')
HOME = {
'加液洗碗刷': (r'(?=.*\bescova\b)(?=.*(?:sabao|detergente))(?=.*(?:dispenser|dispensador|reservatorio))(?=.*(?:cozinha|panela|louca))', r'dente|vaso|sanitario'),
'手持切丝器': (r'(?=.*(?:fatiador|ralador|cortador))(?=.*(?:couve|repolho|madeira))', r'16 em|mandolin|eletric'),
'硅胶马桶刷': (r'(?=.*\bescova\b)(?=.*silicone)(?=.*(?:privada|vaso sanitario|sanitaria))', r'kit|pia|cozinha'),
'按压防臭地漏': (r'(?=.*\bralo\b)(?=.*(?:click|clique|inteligente))(?=.*(?:lavabo|banheiro))', r'adesivo'),
'牙刷收纳架': (r'(?=.*(?:porta|suporte|organizador))(?=.*escova)(?=.*(?:dental|dente))', r'para maquina|creme dental \d+g'),
'防漏密封条': (r'(?=.*\bfita\b)(?=.*(?:vedacao|selante))(?=.*(?:banheiro|cozinha|pia))', r'eletric|telhado'),
'马桶盖': (r'(?=.*\bassento\b)(?=.*sanitario)', r'redutor|adesivo|parafuso|descartavel'),
'厨用围裙': (r'(?=.*\bavental\b)(?=.*(?:cozinha|churrasco|confeitei))', r'luva|touca|descartavel|fantasia'),
'家用地毯': (r'(?=.*\btapete\b)(?=.*(?:felpudo|peludo|macio))(?=.*(?:sala|quarto|sofa))', r'cozinha|banheiro|porta|\bpet\b|passadeira|carro|\d\s*(?:x|/)\s*\d+.*(?:\s[/|]|\sou\s).*\d\s*x\s*\d'),
'迷你加湿器': (r'(?=.*umidificador)(?=.*(?:mini|usb|portatil|egg))', r'filtro|pavio|refil'),
'电动磨刀器': (r'(?=.*(?:amolador|afiador))(?=.*faca)(?=.*(?:eletric|pilha|usb))', r'industrial|pedra'),
'厨房砧板': (r'(?=.*tabua)(?=.*(?:corte|carne|legume))', r'jogo|churrasco|bambu com faca'),
'16合1切菜器': (r'(?=.*\b16\s*(?:em|in|x)\s*1\b)(?=.*(?:cortador|fatiador|picador|ralador|processador))(?=.*(?:legume|vegetai|verdura|fruta|cozinha))', r'unha|cabelo|barba'),
'硅胶刮水器': (r'(?=.*\brodo\b)(?=.*silicone)', r'\b(?:pia|mesa|carro|automotivo|mini|pequeno)\b'),
'折叠迷你拖把': (r'(?=.*\bmini\s*mop\b)(?=.*(?:dobravel|pva|retra|portatil|esponja))', r'\bapenas\b'),
'喷雾拖把': (r'(?=.*\bmop\b)(?=.*spray)', r'capa|apenas|pano para'),
'防水床垫保护罩': (r'(?=.*(?:protetor|capa))(?=.*colchao)(?=.*impermea)', r'colchonete|sofa|travesseiro|berco|box solteiro casal'),
'多层鞋架': (r'(?=.*\bsapateira\b)(?=.*(?:andar|camada|niveis|prateleira|desmontavel))', r'cabra|cabideiro|estante de livros|arara|canfora|pastilha|aromatizante|mofo|gaveta'),
'换季被褥收纳袋': (r'(?=.*(?:organiza|guarda|armazen))(?=.*(?:cobertor|edredom|roupa de cama))(?=.*(?:bolsa|saco|mala|caixa|sacola))', r'vacuo|bomba'),
'冷切食品盒': (r'(?=.*\bporta[ -]?frios\b)', r'garfo|fatiador|descartavel'),
'浴室防滑垫': (r'(?=.*\btapete\b)(?=.*(?:banheiro|banho|box))(?=.*(?:antiderrapante|anti derrapante))', r'cozinha|porta box|piscina|vaso'),
'可伸缩挂杆': (r'(?=.*\b(?:varao|barra)\b)(?=.*(?:extensiv|ajustavel|retratil|telescopic))(?=.*(?:cortina|banheiro|roupas))', r'suporte lateral|sustentacao'),
'浴室置物架': (r'(?=.*\bbanheiro\b)(?=.*\b(?:prateleira|organizador|cantoneira)\b)(?=.*(?:andares|adesiv|parede|furo))', r'porta papel|escova|rodo|gaveta|porta toalha'),
'数字厨房秤': (r'(?=.*balanca)(?=.*(?:cozinha|alimento|culinaria))(?=.*(?:digital|eletronica))', r'carro|chaveiro|joia|corporal|bolso|precisao 0'),
'冰箱收纳盒': (r'(?=.*\b(?:organizador|organizadora)\b)(?=.*\b(?:geladeira|refrigerador)\b)(?=.*(?:gaveta|caixa|pote|cesto))', r'ovo|cobertor|papel|talher|bandeja|lata'),
'水槽沥水架': (r'(?=.*\bescorredor\b)(?=.*\b(?:louca|loucas|pratos)\b)', r'tapete|talher|fruta|alimento'),
'分格收纳盒': (r'(?=.*\b(?:caixa|maleta|estojo)\b)(?=.*(?:divisoria|compartimento))(?=.*(?:joia|micanga|biju|parafuso|organizadora))', r'comprimido|semana|porta relogio|alimentos|tempero'),
'手拉碎菜器': (r'(?=.*(?:triturador|processador|picador))(?=.*(?:manual|corda))(?=.*(?:alimento|legume|alho|tempero))', r'eletric|usb|recarreg'),
'手持磨刀器': (r'(?=.*(?:amolador|afiador))(?=.*facas?)', r'eletric|bateria|pilha|usb|industrial|motor|pedra'),
'厨房防油贴': (r'(?=.*(?:papel|adesivo))(?=.*(?:oleo|gordura|aluminio))(?=.*cozinha)', r'parede 3d|utensilios'),
'自动雨伞': (r'(?=.*guarda[ -]?chuva)(?=.*automatic)', r'capa de chuva|suporte|porta guarda|parabrisa|sombrinha infantil')
}
HOME = {k:(re.compile(a),re.compile(b)) for k, (a, b) in HOME.items()}
HINT = re.compile('maquina|escova|couve|repolho|madeira|sanitario|pia|avental|umidificador|tabua|rodo|silicone|mop|colchao|sapateira|cobertor|edredom|roupa de cama|frios|tapete|varao|barra|banheiro|balanca|geladeira|refrigerador|escorredor|divisoria|compartimento|triturador|processador|picador|afiador|amolador|cozinha|chuva|16')


FOOD_COVER = "食品保鲜罩 · 100只"
FOOD_WORD = re.compile(r"\b(?:alimentos?|comida|pratos?|tigelas?)\b")
COVER_WORD = re.compile(r"\b(?:tampas?|capas?|toucas?|touquinhas?|tocas?)\b")
NON_FOOD_COVER = re.compile(
    r"\b(?:banho|cabelos?|tnt|hospitalar|sanfonadas?|estetica|silicone|reutilizave(?:l|is)|"
    r"papel|garrafas?|aluminio|isopor|panelas?|copos? de|marmitas?|mascaras?|luvas?|"
    r"dupla|duas|dois|tres|trio|combo|brinde|100\s*(?:kg|g|ml|l|cm|mm|m|x|pacotes?))\b|[+%]"
)


def food_cover(t):
    # "Kit com 100" can be one sale unit. Reject ambiguous counts, sizes and mixed uses.
    return ("100" in t and re.findall(r"\d+", t) == ["100"]
            and re.search(r"\b100(?=\b|(?:pcs?|p[cç]s?|un(?:ids?|idades?)?|und?s?|pecas?)\b)", t)
            and FOOD_WORD.search(t) and COVER_WORD.search(t)
            and re.search(r"descartav|elastic|cobrir alimentos?", t)
            and re.search(r"plastic|elastic|filme", t)
            and not NON_FOOD_COVER.search(t))


def comparable(t, home_only=False):
    if not t or SEASONAL.search(t):
        return
    if food_cover(t):
        return "家用", FOOD_COVER
    if PACK.search(t) or MIX.search(t):
        return
    return classify(t, home_only)


def classify(t, home_only=False):
    if NEG.search(t):
        return
    if re.search(r"\bcapas?\b", t) and re.search(r"\b(?:maquina (?:de )?lavar|lavadora(?: de roupas?)?)\b", t):
        if re.search(r"\b(?:kit|tanquinho|painel|silicone|tapete|loucas?|pressao|alta pressao|so tampa|apenas tampa|adesivo|frontal|lava e seca|saco|mangueira)\b", t):
            return
        # Keep material and lid geometry separate. Zipper alone does not identify a top loader.
        top = re.search(r"\b(?:abertura (?:na parte )?superior|tampa superior|top load|abertura em cima)\b", t)
        if re.search(r"\bpvc\b", t):
            backing = [name for word, name in (("poliester", "涤纶"), ("polipropileno", "PP"),
                       ("tnt", "无纺布"), ("algodao", "棉"), ("nylon", "尼龙"))
                       if re.search(r"\b"+word+r"\b", t)]
            if backing:
                material = "PVC+" + "+".join(backing)
            elif re.search(r"\b(?:100\s*%\s*(?:de\s+)?pvc|pvc\s*100\s*%)", t) and not re.search(r"forrad|flanel|forro", t):
                material = "100% PVC"
            else:
                material = "PVC配方待核"
            return "家用", "洗衣机罩 · " + material + ("上开门" if top else "开口待核")
        if re.search(r"\bvinil\b", t):
            return "家用", "洗衣机罩 · Vinil" + ("上开门" if top else "开口待核")
        return "家用", "洗衣机防护罩"
    if HINT.search(t):
        for k, (a, b) in HOME.items():
            if a.match(t) and not b.search(t): return ('家用',k)
    if home_only:
        return
    if re.search(r'\b(?:uniforme|escolar|infantil|pijama|meia|ballet|fantasia|saia box|baby doll|suti[aã]|calcinha|berco|boneca|cinta)\b',t):return
    kind = garment(t)
    if not kind or kind in ('multi','睡衣','泳装','内衣','连体衣','半裙','短上衣','衬衫'):return
    if kind == '连衣裙':
        if re.search(r'\b(?:praia|saida|noiva|fantasia|formatura|madrinha|batizado|dama|festa|casamento|carnaval)\b',t):return
        if re.search(r'\bmidi\b',t): return ('服装','中长连衣裙')
        return ('服装','日常连衣裙')
    if kind == '背心' and not re.search(r'masculin|homem|lingerie|modelador|calcinha',t): return ('服装','背心')
    if kind == '长裤' and re.search('leggin|legin',t): return ('服装','打底裤')
    if kind == '上衣' and re.search('manga[s -]+longa',t): return ('服装','长袖上衣')
    if kind == '上衣' and re.search('manga curta|manguinha',t): return ('服装','短袖上衣')
    if kind == '外套' and re.search(r'\b(?:jaqueta|casaco|moletom)\b',t) and not re.search('calca|bermuda|short|pet|guarda roupa|gato|bolsa',t): return ('服装','夹克与卫衣')
    if kind == 'T恤' and not re.search(r'\b(?:time|futebol|personalizada|religiosa|gospel|anime|natal|crista|aniversario)\b',t): return ('服装','日常T恤')
    if kind == '短裤' and not re.search('modelador|calcinha|bumbum|cinta|meia|pijama|doll',t): return ('服装','日常短裤')
