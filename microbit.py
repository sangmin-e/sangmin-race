# ------------------------------------------------------------
#  TILT RACER 3D - 마이크로비트 컨트롤러 코드
#  Mu Editor -> BBC micro:bit 모드 -> Flash
#  micro:bit V1 / V2 MicroPython 공용 (json, ujson 미사용)
#
#  [보내는 데이터] 50ms마다 한 줄씩 (USB 시리얼, 115200 baud)
#     D,x,y,z,a,b
#     x,y,z : 가속도 센서 값 (약 -2048 ~ 2048)
#     a,b   : A/B 버튼 누름 여부 (1 = 누름, 0 = 안 누름)
#     예) D,-312,40,-1008,1,0
#
#  [받는 명령] 한 글자 + 줄바꿈
#     V : 체크(V) 표시 (연결 확인 / 대기)
#     X : X 표시 (충돌, 게임 오버)
#     G : 게임 중 (기울기 위치를 LED 점으로 표시)
#     1 / 2 : 플레이어 번호 표시 (2인용일 때 누가 P1/P2인지 확인)
# ------------------------------------------------------------
from microbit import *

uart.init(baudrate=115200)

mode = 0      # 0 = 아이콘 표시, 1 = 게임 중(기울기 점)
buf = ''      # 수신 명령 버퍼
col = -1      # 지금 켜져 있는 LED 열
last = running_time()


def command(c):
    global mode, col
    if c == 'V':
        mode = 0
        display.show(Image.YES)
    elif c == 'X':
        mode = 0
        display.show(Image.NO)
    elif c == 'G':
        mode = 1
        col = -1
        display.clear()
    elif c == '1' or c == '2':
        mode = 0
        display.show(c)       # 플레이어 번호 표시 (2인용)


# 초기화 완료 -> 체크 표시
display.show(Image.YES)

while True:
    # ---- 1) 웹 게임에서 온 명령 읽기 (잘못된 데이터는 무시) ----
    try:
        if uart.any():
            data = uart.read()
            if data:
                for ch in data:
                    if ch == 10:            # 줄바꿈 -> 명령 하나 완성
                        if len(buf) > 0:
                            command(buf)
                        buf = ''
                    elif 32 < ch < 127:     # 눈에 보이는 문자만 저장
                        if len(buf) < 8:
                            buf = buf + chr(ch)
                        else:
                            buf = ''
    except Exception:
        buf = ''

    # ---- 2) 50ms마다 센서 값 보내기 ----
    now = running_time()
    if now - last >= 50 or now < last:
        last = now
        try:
            x = accelerometer.get_x()
            y = accelerometer.get_y()
            z = accelerometer.get_z()
            a = 1 if button_a.is_pressed() else 0
            b = 1 if button_b.is_pressed() else 0
            uart.write('D,' + str(x) + ',' + str(y) + ',' + str(z) + ',' +
                       str(a) + ',' + str(b) + '\n')

            # 게임 중에는 기울기 방향을 LED 가운데 줄에 점으로 표시
            if mode == 1:
                c = (x + 1200) * 5 // 2400
                if c < 0:
                    c = 0
                if c > 4:
                    c = 4
                if c != col:
                    if col >= 0:
                        display.set_pixel(col, 2, 0)
                    display.set_pixel(c, 2, 9)
                    col = c
        except Exception:
            pass

    sleep(5)
