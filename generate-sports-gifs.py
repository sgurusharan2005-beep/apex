import os, math
from PIL import Image, ImageDraw

out_dir = 'apex-pwa/assets/sports'
os.makedirs(out_dir, exist_ok=True)

WIDTH, HEIGHT = 160, 160
BG_COLOR = (243, 246, 241, 0) # Transparent
INK = (17, 21, 18, 255)
GREEN = (91, 200, 122, 255)
WHITE = (255, 255, 255, 255)
RED = (220, 50, 50, 255)
YELLOW = (225, 235, 45, 255)
WOOD = (220, 190, 145, 255)
BLUE = (50, 120, 220, 255)

TOTAL_FRAMES = 16

# ==============================================================================
# 1. BADMINTON (Racket & Shuttlecock Smash Impact)
# ==============================================================================
def make_badminton_gif():
    frames = []
    for i in range(TOTAL_FRAMES):
        img = Image.new('RGBA', (WIDTH, HEIGHT), (243, 246, 241, 255))
        d = ImageDraw.Draw(img)
        t = i / TOTAL_FRAMES # 0.0 to 1.0
        
        # Racket on left side
        racket_x = 45
        racket_y = 80
        # Draw racket head (oval)
        rx, ry = 28, 42
        d.ellipse([racket_x - rx, racket_y - ry, racket_x + rx, racket_y + ry], outline=INK, width=4)
        
        # Strings grid
        for sx in range(racket_x - rx + 10, racket_x + rx, 9):
            d.line([sx, racket_y - ry + 8, sx, racket_y + ry - 8], fill=(180, 195, 180, 255), width=1)
        for sy in range(racket_y - ry + 10, racket_y + ry, 10):
            d.line([racket_x - rx + 6, sy, racket_x + rx - 6, sy], fill=(180, 195, 180, 255), width=1)
            
        # Racket shaft & handle
        d.line([racket_x, racket_y + ry, racket_x - 15, racket_y + ry + 36], fill=INK, width=4)
        
        # Shuttlecock trajectory: moves in from right (140), hits racket at t=0.5 (x=55), then flies back to right
        if t < 0.5:
            prog = t / 0.5
            sx = 140 - (140 - 56) * prog
            sy = 50 + (80 - 50) * prog
            angle = -15
            impact = False
        else:
            prog = (t - 0.5) / 0.5
            sx = 56 + (140 - 56) * (prog ** 1.3)
            sy = 80 - (80 - 45) * prog
            angle = 190
            impact = (prog < 0.25)
            
        # Impact shockwave
        if impact:
            imp_r = int((prog / 0.25) * 22) + 6
            d.ellipse([racket_x - imp_r, racket_y - imp_r, racket_x + imp_r, racket_y + imp_r], outline=GREEN, width=3)
            # impact sparks
            for sp in [-1, 1]:
                d.line([racket_x, racket_y + sp * 14, racket_x + 12, racket_y + sp * 24], fill=INK, width=2)
                
        # Draw Shuttlecock: Cork head + conical feathers
        # Cork
        d.ellipse([sx - 8, sy - 8, sx + 8, sy + 8], fill=WHITE, outline=INK, width=2)
        d.chord([sx - 8, sy - 8, sx + 8, sy + 8], 0, 360, fill=(230, 210, 180, 255), outline=INK, width=2)
        # Feathers cone extending back
        if t < 0.5:
            # feathers behind cork (to the right)
            d.polygon([(sx + 6, sy - 5), (sx + 28, sy - 14), (sx + 28, sy + 14), (sx + 6, sy + 5)], fill=WHITE, outline=INK, width=2)
            d.line([sx + 6, sy, sx + 28, sy], fill=GREEN, width=2)
            d.line([sx + 18, sy - 10, sx + 18, sy + 10], fill=GREEN, width=2)
        else:
            # feathers behind cork (to the left when flying back)
            d.polygon([(sx - 6, sy - 5), (sx - 28, sy - 14), (sx - 28, sy + 14), (sx - 6, sy + 5)], fill=WHITE, outline=INK, width=2)
            d.line([sx - 6, sy, sx - 28, sy], fill=GREEN, width=2)
            d.line([sx - 18, sy - 10, sx - 18, sy + 10], fill=GREEN, width=2)
            
        frames.append(img.convert('P', palette=Image.ADAPTIVE))
    frames[0].save(f'{out_dir}/badminton.gif', save_all=True, append_images=frames[1:], duration=60, loop=0)
    print("Saved badminton.gif")

# ==============================================================================
# 2. TENNIS (Racket Strings & Spinning Tennis Ball Sweet Spot Hit)
# ==============================================================================
def make_tennis_gif():
    frames = []
    for i in range(TOTAL_FRAMES):
        img = Image.new('RGBA', (WIDTH, HEIGHT), (243, 246, 241, 255))
        d = ImageDraw.Draw(img)
        t = i / TOTAL_FRAMES
        
        # Racket head centered in upper-left
        rx_c, ry_c = 65, 75
        rw, rh = 34, 46
        d.ellipse([rx_c - rw, ry_c - rh, rx_c + rw, ry_c + rh], outline=INK, width=5)
        d.ellipse([rx_c - rw - 3, ry_c - rh - 3, rx_c + rw + 3, ry_c + rh + 3], outline=GREEN, width=2)
        
        # Strings pattern
        for sx in range(rx_c - rw + 10, rx_c + rw, 9):
            d.line([sx, ry_c - rh + 8, sx, ry_c + rh - 8], fill=(140, 160, 140, 255), width=1)
        for sy in range(ry_c - rh + 10, ry_c + rh, 10):
            d.line([rx_c - rw + 8, sy, rx_c + rw - 8, sy], fill=(140, 160, 140, 255), width=1)
            
        # Throat & Handle
        d.polygon([(rx_c - 8, ry_c + rh), (rx_c + 8, ry_c + rh), (rx_c + 20, ry_c + rh + 35), (rx_c - 10, ry_c + rh + 35)], fill=INK)
        
        # Ball animation: flies in from bottom-right (145, 135) to sweet spot (65, 75)
        if t < 0.5:
            prog = t / 0.5
            bx = 145 - (145 - rx_c) * prog
            by = 135 - (135 - ry_c) * prog
            br = 18 - 2 * math.sin(prog * math.pi)
            squash = 1.0
            impact = False
        else:
            prog = (t - 0.5) / 0.5
            bx = rx_c + (145 - rx_c) * (prog ** 1.2)
            by = ry_c - 40 * math.sin(prog * math.pi) - 20 * prog
            br = 18
            squash = 0.7 if prog < 0.2 else 1.0
            impact = (prog < 0.3)
            
        # Draw impact burst
        if impact:
            burst_r = int((prog / 0.3) * 28) + 6
            d.ellipse([rx_c - burst_r, ry_c - burst_r, rx_c + burst_r, ry_c + burst_r], outline=GREEN, width=3)
            d.line([rx_c + 10, ry_c - 10, rx_c + 25, ry_c - 25], fill=INK, width=2)
            d.line([rx_c + 15, ry_c + 5, rx_c + 32, ry_c + 10], fill=INK, width=2)
            
        # Draw Tennis Ball (optic yellow with white curved seam)
        bw = int(br * squash)
        bh = int(br * (2.0 - squash))
        d.ellipse([bx - bw, by - bh, bx + bw, by + bh], fill=YELLOW, outline=INK, width=2)
        # Curved seams
        rot = (t * math.pi * 3)
        d.arc([bx - bw + 3, by - bh + 2, bx + bw - 3, by + bh - 2], 40 + int(math.sin(rot)*25), 160 + int(math.sin(rot)*25), fill=WHITE, width=2)
        d.arc([bx - bw + 3, by - bh + 2, bx + bw - 3, by + bh - 2], 220 + int(math.sin(rot)*25), 340 + int(math.sin(rot)*25), fill=WHITE, width=2)
        
        frames.append(img.convert('P', palette=Image.ADAPTIVE))
    frames[0].save(f'{out_dir}/tennis.gif', save_all=True, append_images=frames[1:], duration=60, loop=0)
    print("Saved tennis.gif")

# ==============================================================================
# 3. PICKLEBALL (Paddle & Perforated Ball Pop Volley)
# ==============================================================================
def make_pickleball_gif():
    frames = []
    for i in range(TOTAL_FRAMES):
        img = Image.new('RGBA', (WIDTH, HEIGHT), (243, 246, 241, 255))
        d = ImageDraw.Draw(img)
        t = i / TOTAL_FRAMES
        
        # Paddle on left: rounded rectangle
        px, py = 50, 75
        pw, ph = 26, 38
        # Paddle face
        d.rounded_rectangle([px - pw, py - ph, px + pw, py + ph], radius=12, fill=GREEN, outline=INK, width=4)
        # Paddle edge guard ring
        d.rounded_rectangle([px - pw + 3, py - ph + 3, px + pw - 3, py + ph - 3], radius=10, outline=INK, width=2)
        # Honeycomb texture dots
        for dot_x in [-10, 0, 10]:
            for dot_y in [-18, -6, 6, 18]:
                d.ellipse([px + dot_x - 1, py + dot_y - 1, px + dot_x + 1, py + dot_y + 1], fill=INK)
        # Paddle Handle
        d.rectangle([px - 6, py + ph, px + 6, py + ph + 30], fill=WHITE, outline=INK, width=3)
        d.line([px - 5, py + ph + 8, px + 5, py + ph + 8], fill=INK, width=1)
        d.line([px - 5, py + ph + 16, px + 5, py + ph + 16], fill=INK, width=1)
        d.line([px - 5, py + ph + 24, px + 5, py + ph + 24], fill=INK, width=1)
        
        # Pickleball movement
        if t < 0.5:
            prog = t / 0.5
            bx = 140 - (140 - 74) * prog
            by = 45 + (75 - 45) * prog
            impact = False
        else:
            prog = (t - 0.5) / 0.5
            bx = 74 + (140 - 74) * (prog ** 1.3)
            by = 75 - (75 - 40) * prog
            impact = (prog < 0.3)
            
        # POP burst at impact
        if impact:
            pop_r = int((prog / 0.3) * 26) + 4
            d.ellipse([px + pw - 4 - pop_r, py - pop_r, px + pw - 4 + pop_r, py + pop_r], outline=INK, width=3)
            d.text((px + pw + 8, py - 28), "POP!", fill=INK)
            
        # Draw Perforated Pickleball (Yellow with holes)
        br = 16
        d.ellipse([bx - br, by - br, bx + br, by + br], fill=YELLOW, outline=INK, width=2)
        # Perforated circular holes
        rot = t * 6.28
        holes = [
            (0, 0),
            (8 * math.cos(rot), 8 * math.sin(rot)),
            (8 * math.cos(rot + 2.09), 8 * math.sin(rot + 2.09)),
            (8 * math.cos(rot + 4.18), 8 * math.sin(rot + 4.18)),
            (12 * math.cos(rot + 1.0), 12 * math.sin(rot + 1.0)),
            (12 * math.cos(rot + 3.1), 12 * math.sin(rot + 3.1))
        ]
        for hx, hy in holes:
            if math.hypot(hx, hy) < br - 3:
                d.ellipse([bx + hx - 2, by + hy - 2, bx + hx + 2, by + hy + 2], fill=INK)
                
        frames.append(img.convert('P', palette=Image.ADAPTIVE))
    frames[0].save(f'{out_dir}/pickleball.gif', save_all=True, append_images=frames[1:], duration=60, loop=0)
    print("Saved pickleball.gif")

# ==============================================================================
# 4. BOWLING (Ball Rolls Down Polished Lane & Explodes Pins into Strike)
# ==============================================================================
def create_pin_sprite(scale=1.0):
    w, h = int(24 * scale), int(44 * scale)
    surf = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(surf)
    cx = w / 2

    # Head sphere
    hr = 5 * scale
    d.ellipse([cx - hr, 2 * scale, cx + hr, 12 * scale], fill=WHITE, outline=INK, width=2)
    # Neck and contoured body
    d.polygon([
        (cx - 3 * scale, 11 * scale), (cx + 3 * scale, 11 * scale),
        (cx + 8 * scale, 28 * scale), (cx + 6 * scale, 39 * scale),
        (cx - 6 * scale, 39 * scale), (cx - 8 * scale, 28 * scale)
    ], fill=WHITE, outline=INK, width=2)
    # Rounded base
    d.ellipse([cx - 6 * scale, 36 * scale, cx + 6 * scale, 42 * scale], fill=WHITE, outline=INK, width=2)
    # 2 Red neck stripes
    d.line([cx - 4 * scale, 15 * scale, cx + 4 * scale, 15 * scale], fill=RED, width=2)
    d.line([cx - 5 * scale, 19 * scale, cx + 5 * scale, 19 * scale], fill=RED, width=2)
    return surf

def make_bowling_gif():
    pin_front = create_pin_sprite(1.0)
    pin_back = create_pin_sprite(0.85)
    frames = []

    pins_data = [
        {'x': 102, 'y': 104, 'sprite': pin_front, 'dx': 35, 'dy': -30, 'rot': 320},   # Headpin 1
        {'x': 118, 'y': 95,  'sprite': pin_back,  'dx': -30, 'dy': -48, 'rot': -420},  # Pin 2
        {'x': 122, 'y': 104, 'sprite': pin_front, 'dx': 25, 'dy': 35,  'rot': 400},   # Pin 3
        {'x': 132, 'y': 86,  'sprite': pin_back,  'dx': -40, 'dy': -35, 'rot': -360},  # Pin 4
        {'x': 136, 'y': 98,  'sprite': pin_back,  'dx': 40, 'dy': -10, 'rot': 280},   # Pin 5
        {'x': 138, 'y': 106, 'sprite': pin_front, 'dx': 30, 'dy': 40,  'rot': 440},   # Pin 6
    ]

    WOOD_LANE = (228, 198, 155, 255)
    LANE_LINE_COL = (195, 165, 125, 255)

    for i in range(TOTAL_FRAMES):
        img = Image.new('RGBA', (WIDTH, HEIGHT), (243, 246, 241, 255))
        d = ImageDraw.Draw(img)
        t = i / TOTAL_FRAMES

        # Minimalist Line-Art Bowling Lane
        lane_y = 124
        d.rectangle([12, lane_y, 148, lane_y + 12], fill=WOOD_LANE, outline=INK, width=3)
        d.line([14, lane_y + 4, 146, lane_y + 4], fill=LANE_LINE_COL, width=1)
        d.line([14, lane_y + 8, 146, lane_y + 8], fill=LANE_LINE_COL, width=1)
        # Lane arrow guide
        d.polygon([(46, lane_y - 8), (54, lane_y - 14), (54, lane_y - 11), (50, lane_y - 8), (54, lane_y - 5), (54, lane_y - 2)], fill=INK)

        # Ball trajectory & rolling
        hit_t = 0.44
        ball_r = 16
        ball_floor_y = lane_y - ball_r + 2

        if t < hit_t:
            prog = t / hit_t
            bx = -12 + (94 - (-12)) * prog
            by = ball_floor_y
            impact = False
        else:
            prog = (t - hit_t) / (1.0 - hit_t)
            bx = 94 + (175 - 94) * (prog ** 0.85)
            by = ball_floor_y - 6 * math.sin(prog * math.pi)
            impact = (prog < 0.35)

        # Pins sorted back-to-front
        sorted_pins = sorted(pins_data, key=lambda p: p['y'])
        for p in sorted_pins:
            if t < hit_t:
                cur_x = p['x']
                cur_y = p['y']
                cur_rot = 0
            else:
                p_prog = (t - hit_t) / (1.0 - hit_t)
                cur_x = p['x'] + p['dx'] * (p_prog ** 0.75)
                cur_y = p['y'] + p['dy'] * (p_prog ** 0.75)
                cur_rot = p['rot'] * p_prog

            sprite = p['sprite']
            if cur_rot != 0:
                rotated = sprite.rotate(cur_rot, resample=Image.BICUBIC, expand=True)
                rw, rh = rotated.size
                img.paste(rotated, (int(cur_x - rw / 2), int(cur_y - rh / 2)), rotated)
            else:
                pw, ph = sprite.size
                img.paste(sprite, (int(cur_x - pw / 2), int(cur_y - ph / 2)), sprite)

        # Impact shockwaves & Strike effects
        if impact:
            p_prog = (t - hit_t) / (1.0 - hit_t)
            sub = p_prog / 0.35
            shock_r = int(sub * 28) + 6
            d.ellipse([102 - shock_r, 102 - shock_r, 102 + shock_r, 102 + shock_r], outline=GREEN, width=3)
            for sp_a in [30, 80, 140, 200, 260, 320]:
                rad = math.radians(sp_a)
                s_len = 8 + sub * 12
                sx1 = 102 + math.cos(rad) * 8
                sy1 = 102 + math.sin(rad) * 8
                sx2 = 102 + math.cos(rad) * (8 + s_len)
                sy2 = 102 + math.sin(rad) * (8 + s_len)
                d.line([sx1, sy1, sx2, sy2], fill=INK, width=2)
            if sub > 0.15:
                d.text((58, 42), "STRIKE!", fill=INK)

        # Bowling Ball with gloss reflection & rotating finger holes
        d.ellipse([bx - ball_r, by - ball_r, bx + ball_r, by + ball_r], fill=INK, outline=INK, width=2)
        d.arc([bx - ball_r + 2, by - ball_r + 2, bx + ball_r - 6, by + ball_r - 6], 160, 260, fill=WHITE, width=2)
        d.ellipse([bx - ball_r + 5, by - ball_r + 5, bx - ball_r + 8, by - ball_r + 8], fill=WHITE)

        rot_angle = t * math.pi * 6
        hole_dist = 6
        holes = [
            (hole_dist * math.cos(rot_angle), hole_dist * math.sin(rot_angle)),
            (hole_dist * math.cos(rot_angle + 1.2), hole_dist * math.sin(rot_angle + 1.2)),
            ((hole_dist + 4) * math.cos(rot_angle + 0.6), (hole_dist + 4) * math.sin(rot_angle + 0.6))
        ]
        for hx, hy in holes:
            if math.hypot(hx, hy) < ball_r - 3:
                d.ellipse([bx + hx - 2, by + hy - 2, bx + hx + 2, by + hy + 2], fill=WHITE)
                d.ellipse([bx + hx - 1, by + hy - 1, bx + hx + 1, by + hy + 1], fill=(100, 105, 100, 255))

        frames.append(img.convert('P', palette=Image.ADAPTIVE))

    frames[0].save(f'{out_dir}/bowling.gif', save_all=True, append_images=frames[1:], duration=60, loop=0)
    print("Saved bowling.gif")

# ==============================================================================
# 5. TABLE TENNIS (Dual Paddle Fast Looping Rally over Net)
# ==============================================================================
def make_tabletennis_gif():
    frames = []
    for i in range(TOTAL_FRAMES):
        img = Image.new('RGBA', (WIDTH, HEIGHT), (243, 246, 241, 255))
        d = ImageDraw.Draw(img)
        t = i / TOTAL_FRAMES
        
        # Table surface line & Net in center
        table_y = 110
        d.line([15, table_y, 145, table_y], fill=INK, width=4)
        d.line([80, table_y - 24, 80, table_y], fill=WHITE, width=4)
        d.line([80, table_y - 24, 80, table_y], fill=INK, width=2)
        # Net top white tape
        d.ellipse([78, table_y - 26, 82, table_y - 22], fill=GREEN)
        
        # Left Paddle (Red)
        lp_y = 75 + 10 * math.sin(t * math.pi * 2)
        d.ellipse([22, lp_y - 18, 38, lp_y + 18], fill=RED, outline=INK, width=3)
        d.line([30, lp_y + 18, 30, lp_y + 36], fill=WOOD, width=4)
        
        # Right Paddle (Black)
        rp_y = 75 - 10 * math.sin(t * math.pi * 2)
        d.ellipse([122, rp_y - 18, 138, rp_y + 18], fill=INK, outline=GREEN, width=3)
        d.line([130, rp_y + 18, 130, rp_y + 36], fill=WOOD, width=4)
        
        # Ball trajectory in full loop
        # From left paddle (38, 75) -> bounce on left table (60, 105) -> arc over net -> right paddle (122, 75) -> return!
        if t < 0.5:
            prog = t / 0.5 # 0 to 1
            bx = 38 + (122 - 38) * prog
            # parabolic bounce
            if prog < 0.4:
                # falling to table
                sub = prog / 0.4
                by = 75 + (104 - 75) * (sub ** 2)
            else:
                # bouncing over net to right paddle
                sub = (prog - 0.4) / 0.6
                by = 104 - 36 * math.sin(sub * math.pi) + (rp_y - 104) * sub
        else:
            prog = (t - 0.5) / 0.5
            bx = 122 - (122 - 38) * prog
            if prog < 0.4:
                sub = prog / 0.4
                by = rp_y + (104 - rp_y) * (sub ** 2)
            else:
                sub = (prog - 0.4) / 0.6
                by = 104 - 36 * math.sin(sub * math.pi) + (lp_y - 104) * sub
                
        # Draw 40mm Orange Table Tennis Ball
        d.ellipse([bx - 6, by - 6, bx + 6, by + 6], fill=(255, 140, 30, 255), outline=INK, width=2)
        # speed lines
        if t < 0.5:
            d.line([bx - 10, by, bx - 16, by], fill=(180, 180, 180, 255), width=2)
        else:
            d.line([bx + 10, by, bx + 16, by], fill=(180, 180, 180, 255), width=2)
            
        frames.append(img.convert('P', palette=Image.ADAPTIVE))
    frames[0].save(f'{out_dir}/tabletennis.gif', save_all=True, append_images=frames[1:], duration=55, loop=0)
    print("Saved tabletennis.gif")

# ==============================================================================
# 6. SNOOKER (Cue Tip Striking Cue Ball & Potting Red into Pocket)
# ==============================================================================
def make_snooker_gif():
    frames = []
    for i in range(TOTAL_FRAMES):
        img = Image.new('RGBA', (WIDTH, HEIGHT), (243, 246, 241, 255))
        d = ImageDraw.Draw(img)
        t = i / TOTAL_FRAMES
        
        # Corner Pocket in top-right
        pocket_x, pocket_y = 135, 30
        d.ellipse([pocket_x - 18, pocket_y - 18, pocket_x + 18, pocket_y + 18], fill=INK)
        d.arc([pocket_x - 22, pocket_y - 22, pocket_x + 22, pocket_y + 22], 120, 300, fill=(200, 170, 70, 255), width=3)
        
        # Cue animation: slides back and forth in aiming stroke, then strikes at t=0.4
        if t < 0.4:
            stroke = math.sin((t / 0.4) * math.pi) * 14
            cue_contact = False
        else:
            stroke = -6
            cue_contact = True
            
        cue_tip_x = 35 + stroke
        cue_tip_y = 115 - stroke * 0.75
        
        # Cue Stick (Ash wood + brass ferrule + blue chalk tip)
        cue_end_x = cue_tip_x - 70
        cue_end_y = cue_tip_y + 52
        d.line([cue_end_x, cue_end_y, cue_tip_x, cue_tip_y], fill=WOOD, width=6)
        # brass ferrule
        d.line([cue_tip_x - 8, cue_tip_y + 6, cue_tip_x - 3, cue_tip_y + 2], fill=(210, 180, 60, 255), width=5)
        # blue chalk tip
        d.line([cue_tip_x - 3, cue_tip_y + 2, cue_tip_x, cue_tip_y], fill=BLUE, width=4)
        
        # White Cue Ball (at ~50, 105 initially)
        if t < 0.4:
            wx, wy = 50, 105
            rx, ry = 85, 75
            impact = False
            potted = False
        elif t < 0.65:
            prog = (t - 0.4) / 0.25
            wx = 50 + (80 - 50) * prog
            wy = 105 - (105 - 80) * prog
            rx, ry = 85, 75
            impact = (prog > 0.8)
            potted = False
        else:
            prog = (t - 0.65) / 0.35
            wx = 80 + 10 * prog
            wy = 80 + 15 * prog
            # Red ball travels towards corner pocket!
            rx = 85 + (pocket_x - 85) * prog
            ry = 75 - (75 - pocket_y) * prog
            impact = False
            potted = (prog > 0.85)
            
        # Draw White Cue Ball
        d.ellipse([wx - 10, wy - 10, wx + 10, wy + 10], fill=WHITE, outline=INK, width=2)
        
        # Draw Red Ball (shrinks into pocket when potted)
        if not potted:
            red_r = 10
            d.ellipse([rx - red_r, ry - red_r, rx + red_r, ry + red_r], fill=RED, outline=INK, width=2)
            # specular shine
            d.ellipse([rx - 4, ry - 6, rx - 1, ry - 3], fill=WHITE)
            
        # Draw Black 8-Ball positioned nearby
        bx, by = 105, 95
        d.ellipse([bx - 10, by - 10, bx + 10, by + 10], fill=INK, outline=WHITE, width=1)
        d.ellipse([bx - 4, by - 4, bx + 4, by + 4], fill=WHITE)
        d.text((bx - 2, by - 4), "7", fill=INK)
        
        # Clack impact sparks
        if impact:
            d.line([85, 75, 95, 65], fill=YELLOW, width=2)
            d.line([85, 75, 75, 65], fill=YELLOW, width=2)
            d.line([85, 75, 95, 85], fill=YELLOW, width=2)
            
        frames.append(img.convert('P', palette=Image.ADAPTIVE))
    frames[0].save(f'{out_dir}/snooker.gif', save_all=True, append_images=frames[1:], duration=60, loop=0)
    print("Saved snooker.gif")

import sys

ALL_GIFS = {
    'badminton': make_badminton_gif,
    'tennis': make_tennis_gif,
    'pickleball': make_pickleball_gif,
    'bowling': make_bowling_gif,
    'tabletennis': make_tabletennis_gif,
    'snooker': make_snooker_gif,
}

# Usage: python generate-sports-gifs.py            -> all 6
#        python generate-sports-gifs.py squash     -> only the named sport(s)
selected = sys.argv[1:] or list(ALL_GIFS)
for name in selected:
    ALL_GIFS[name]()
print(f"Created {len(selected)} close-up sport GIF(s)")
