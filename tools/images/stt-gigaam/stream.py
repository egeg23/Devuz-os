# SPDX-License-Identifier: LGPL-2.1-or-later
"""Живое распознавание (поток) для суфлёра: фразы по паузам и текст «на лету».

Почему не потоковый граф авторов. У GigaAM Multilingual v2 он есть (окно
вперёд 160/320/640 мс), но замер на наших записях (docs/stt-uz-results.md)
дал на 2–4 пункта больше ошибок, чем запись целиком (русский — 4,5% против
2,5%), и в 2,5 раза больше счёта; второй набор графов — ещё ~3 ГБ памяти.
Поэтому здесь «псевдопоток» на тех же графах, что у записей:
  * детектор речи (vad.py) режет поток на фразы: начало — вероятность речи
    ≥ 0,5, конец — пауза дольше `pause` (0,5 с по умолчанию);
  * пока фраза идёт — промежуточный текст: фраза с начала распознаётся
    заново каждые ~0,64 с новой речи, но не чаще, чем позволяет скорость
    (интервал ≥ 2 × время прошлого распознавания — поток не отстаёт) и не
    в начавшейся паузе (там нужен счёт окончательному тексту);
  * фраза кончилась — окончательный текст по всей фразе: точность как у
    записи целиком (модель видит всю фразу);
  * окончательный текст считается заранее, с первых ~0,2 с паузы: дошла
    пауза до `pause` — он готов сразу; речь продолжилась — выбрасывается;
  * фраза длиннее `max_s` (15 с) режется по самому тихому месту последних
    5 с: суфлёру нужен текст, а не монолог в конце (резать короче — хуже
    точность: замер stt-stream с 10 с дал русскому 6,0% вместо 3,3%).
Время — секунды от начала потока (по отсчётам, а не по часам).
"""
import time

import numpy as np

import vad as vadmod

SR = 16000


class Session:
    """Один поток PCM. recognize(моно float32 16 кГц) → текст.
    События — словари: partial / final (см. server.py)."""

    def __init__(self, recognize, detector, sr=16000, pause=0.5, partial_s=0.64,
                 max_s=15.0, preroll=0.3, min_speech=0.2, resample=None, clock=time.monotonic):
        if sr not in (8000, 16000):
            raise ValueError("частота потока — 8000 или 16000")
        self.recognize, self.vad, self.sr = recognize, detector, sr
        self.win = detector.window
        self.pause_w = max(1, int(round(pause * sr / self.win)))
        # Окончательный текст считаем заранее — с первых ~0,2 с паузы: дошла
        # пауза до pause — он готов сразу, речь продолжилась — выбрасываем.
        self.spec_w = max(1, min(self.pause_w - 1, int(round(0.2 * sr / self.win))))
        self.spec = None
        self.partial_n = int(partial_s * sr)
        self.max_n, self.pre_n = int(max_s * sr), int(preroll * sr)
        self.min_speech_w = max(1, int(round(min_speech * sr / self.win)))
        self.resample = resample
        self.clock = clock
        self.buf = np.zeros(0, np.float32)  # звук с начала текущей фразы (или хвост тишины)
        self.buf_at = 0                       # отсчёт потока, с которого начинается buf
        self.total = 0                        # отсчётов принято
        self.vad_at = 0                       # отсчётов прошло через детектор
        self.in_speech = False
        self.speech_w = 0                     # окон речи во фразе
        self.silence_w = 0                    # окон тишины подряд
        self.last_speech_end = 0              # отсчёт конца последнего окна речи
        self.utt_start = 0
        self.onset = 0                        # начало речи во фразе (для замера задержки)
        self.probs = []                       # вероятности окон фразы
        self.n = 0                            # номер фразы
        self.last_partial_at = 0
        self.last_partial_text = ""
        self.cost = 0.0                       # секунд на прошлое распознавание
        self.finals = 0
        self.busy_s = 0.0                     # всего секунд распознавания

    # --- распознавание ---------------------------------------------------
    def _text(self, x):
        if self.sr != SR:
            x = self.resample(x, self.sr, SR)
        t0 = self.clock()
        t = self.recognize(x)
        self.cost = self.clock() - t0
        self.busy_s += self.cost
        return t

    def _final(self, end_n):
        """Фраза [utt_start, end_n) + 0,2 с хвоста → событие final."""
        tail = min(int(0.2 * self.sr), self.buf_at + len(self.buf) - end_n)
        a = self.utt_start - self.buf_at
        b = end_n - self.buf_at + max(0, tail)
        x = self.buf[max(0, a):b]
        ev = None
        if self.speech_w >= self.min_speech_w and len(x):
            sp = self.spec
            text = sp[2] if sp and sp[0] == self.utt_start and sp[1] == end_n else self._text(x)
            if text:
                ev = {"type": "final", "id": self.n, "start": round(self.utt_start / self.sr, 2),
                      "end": round(end_n / self.sr, 2), "text": text}
                self.finals += 1
        self.spec = None
        self.n += 1 if ev or self.last_partial_text else 0
        self.in_speech = False
        self.speech_w = self.silence_w = 0
        self.probs = []
        self.last_partial_text = ""
        # Хвост после конца фразы остаётся: в нём может начаться следующая.
        keep_from = end_n - self.buf_at
        self.buf = self.buf[keep_from:]
        self.buf_at = end_n
        return ev

    def _partial(self):
        x = self.buf[self.utt_start - self.buf_at:]
        text = self._text(x)
        self.last_partial_at = self.buf_at + len(self.buf)
        if text and text != self.last_partial_text:
            self.last_partial_text = text
            return {"type": "partial", "id": self.n, "start": round(self.utt_start / self.sr, 2),
                    "text": text}
        return None

    # --- поток -------------------------------------------------------------
    def feed(self, pcm):
        """Новые отсчёты (float32 −1…1) → список событий."""
        x = np.asarray(pcm, np.float32)
        self.buf = np.concatenate([self.buf, x])
        self.total += len(x)
        events = []
        probs = self.vad.feed(x)
        for p in probs:
            w_end = self.vad_at + self.win
            self.vad_at = w_end
            if not self.in_speech:
                if p >= vadmod.ON:
                    self.in_speech = True
                    self.utt_start = max(self.buf_at, w_end - self.win - self.pre_n)
                    self.onset = w_end - self.win  # где детектор услышал речь (без преролла)
                    self.speech_w, self.silence_w = 1, 0
                    self.last_speech_end = w_end
                    self.last_partial_at = w_end
                    self.probs = [p]
                else:
                    # Вне фразы держим только преролл.
                    drop = (w_end - self.pre_n) - self.buf_at
                    if drop > 0:
                        self.buf = self.buf[drop:]
                        self.buf_at += drop
                continue
            self.probs.append(p)
            if p >= vadmod.OFF:
                self.speech_w += 1
                self.silence_w = 0
                self.last_speech_end = w_end
                self.spec = None
            else:
                self.silence_w += 1
                if self.silence_w == self.spec_w and self.speech_w >= self.min_speech_w:
                    end = self.last_speech_end
                    tail = min(int(0.2 * self.sr), w_end - end)
                    x = self.buf[self.utt_start - self.buf_at:end - self.buf_at + tail]
                    self.spec = (self.utt_start, end, self._text(x) if len(x) else "")
            if self.silence_w >= self.pause_w:
                ev = self._final(self.last_speech_end)
                if ev:
                    events.append(ev)
                continue
            if w_end - self.utt_start >= self.max_n:
                # Длинная фраза: режем по самому тихому окну последних 5 с.
                k = min(len(self.probs), int(5 * self.sr / self.win))
                tail = np.asarray(self.probs[-k:])
                cut = w_end - (k - int(np.argmin(tail)) - 1) * self.win
                ev = self._final(cut)
                if ev:
                    events.append(ev)
                # Остаток после разреза — продолжение речи: новая фраза сразу.
                self.in_speech = True
                self.utt_start = self.onset = cut
                self.speech_w, self.silence_w = 1, 0
                self.last_partial_at = cut
                self.probs = []
                continue
        # Промежуточный текст — не на каждом окне, а когда набралось речи
        # и прошлое распознавание не держит поток.
        # Тишина уже началась — промежуточный не считаем: скорее всего это
        # конец фразы, и счёт нужен окончательному тексту (замер stt-stream:
        # промежуточный перед самым концом удваивал задержку окончательного).
        if self.in_speech and self.speech_w >= self.min_speech_w and self.silence_w < self.spec_w:
            new = self.last_speech_end - self.last_partial_at  # новой речи, не тишины
            if new >= max(self.partial_n, int(2.0 * self.cost * self.sr)):
                ev = self._partial()
                if ev:
                    events.append(ev)
        return events

    def flush(self):
        """Конец потока: недоговорённая фраза → окончательный текст."""
        if self.in_speech:
            ev = self._final(max(self.last_speech_end, self.utt_start))
            return [ev] if ev else []
        return []

    @property
    def seconds(self):
        return self.total / self.sr
