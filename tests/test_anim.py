#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""翻页过渡的四种：无 / 平移 / 淡变 / 翻影。

这层最容易出的两类问题都在这里盯着：
① 状态说一套、画出来一套（选了淡变却直接跳页）；
② 动画留下的中间态没收干净（页面停在半透明、暗带挂在视口上不走）。
"""
import sys, re
sys.path.insert(0, __file__.rsplit('/', 1)[0])

from common import Checks, server, browser, page, open_shelf, load_books
from playwright.sync_api import sync_playwright

KINDS = ['none', 'slide', 'fade', 'shade']


def open_book(pg, name='big.epub', tries=25):
    load_books(pg, name, wait=5000)
    pg.evaluate("()=>document.querySelector('.book').click()")
    for _ in range(tries):
        pg.wait_for_timeout(500)
        if pg.evaluate("()=>!!window.Zhijian.Reader.data()"):
            return True
    return False


def pageno(pg):
    return pg.evaluate("()=>document.querySelector('#r-pageno').textContent.trim()")


def main():
    c = Checks('翻页过渡')
    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b, 1243, 1000) as pg:
        open_shelf(pg, u, wait=800)
        if not open_book(pg):
            c('开书', False); return c.finish()

        # ---------- 面板 ----------
        pg.evaluate("()=>document.querySelector('#r-settings').click()")
        pg.wait_for_timeout(500)
        btns = pg.evaluate("()=>[...document.querySelectorAll('#anim button')].map(b=>b.dataset.v)")
        c.eq('面板里有四个选项', btns, KINDS)
        c.eq('默认是平移', pg.evaluate("()=>window.Zhijian.S.cfg.settings.anim"), 'slide')

        # ---------- 切成四种，dataset 与设置都要跟上 ----------
        for k in KINDS:
            pg.evaluate("(k)=>document.querySelector(`#anim button[data-v=\"${k}\"]`).click()", k)
            pg.wait_for_timeout(350)
            c.eq(f'切到「{k}」：dataset 与设置一致', pg.evaluate(
                "()=>[document.querySelector('#reader').dataset.anim, window.Zhijian.S.cfg.settings.anim]"), [k, k])

        # ---------- 无：位移直接到位，不留过渡 ----------
        pg.evaluate("()=>document.querySelector('#anim button[data-v=\"none\"]').click()")
        pg.wait_for_timeout(350)
        pg.evaluate("()=>document.querySelector('#r-right-close').click()")
        pg.wait_for_timeout(400)
        before = pageno(pg)
        none_mid = pg.evaluate("""()=>{const R=window.Zhijian.Reader, f=document.querySelector('#r-flow');
          R.next();
          return {op:getComputedStyle(f).opacity,
                  trans:[...f.getAnimations()].map(a=>a.transitionProperty||a.animationName),
                  turned: document.querySelector('#r-pageno').textContent.trim()!==''}}""")
        pg.wait_for_timeout(300)
        c.eq('「无」翻页不产生过渡', none_mid['trans'], [])
        c.eq('「无」翻页后不透明', none_mid['op'], '1')
        c.eq('「无」也真的翻过去了', pageno(pg) != before, True)

        # ---------- 淡变：中间确实淡过，收尾必须回到 1 ----------
        pg.evaluate("()=>document.querySelector('#r-settings').click()")
        pg.wait_for_timeout(300)
        pg.evaluate("()=>document.querySelector('#anim button[data-v=\"fade\"]').click()")
        pg.wait_for_timeout(300)
        pg.evaluate("()=>document.querySelector('#r-right-close').click()")
        pg.wait_for_timeout(400)
        fade = pg.evaluate("""()=>{const R=window.Zhijian.Reader, f=document.querySelector('#r-flow');
          R.next();
          const t=f.getAnimations().find(a=>a.transitionProperty==='opacity');
          if (!t) return {has:false};
          const dur=t.effect.getTiming().duration;
          t.pause(); t.currentTime=45;
          const mid=+getComputedStyle(f).opacity;
          /* 量完必须 cancel：暂停中的 transition 会一直把 opacity 钉在它的终值上，
             留着它，后面「收尾回到 1」就永远不成立（这条断言曾因此假红一次） */
          t.cancel();
          return {has:true, dur, mid}}""")
        c.eq('淡变有 opacity 过渡', fade.get('has'), True)
        c('淡变中途确实变淡', fade.get('mid', 1) < 0.95)
        # 无头环境里帧是按需出的：opacity 的 100ms 过渡要等下一帧才推进，
        # 实测能拖到 500ms 之后。这里轮询到 2.5s，等的是「最终回到 1」，不是某一帧
        back = '0'
        for _ in range(25):
            back = pg.evaluate("()=>getComputedStyle(document.querySelector('#r-flow')).opacity")
            if back == '1': break
            pg.wait_for_timeout(100)
        c.eq('淡变结束后回到不透明', back, '1')

        # 连点两次：第一支定时器作废，页面不会卡在半透明
        pg.evaluate("()=>{const R=window.Zhijian.Reader; R.next(); R.next();}")
        pg.wait_for_timeout(600)
        c.eq('连点两次后仍然不透明', pg.evaluate("()=>getComputedStyle(document.querySelector('#r-flow')).opacity"), '1')
        c.eq('连点两次后位移与前移两屏一致', pg.evaluate(
            "()=>{const R=window.Zhijian.Reader; return Math.abs(parseFloat(document.querySelector('#r-flow').style.transform.replace(/[^\\-0-9.]/g,'')) - R.baseTx());}") < 1, True)

        # ---------- 翻影：有暗带、方向对、不挡点击 ----------
        pg.evaluate("()=>document.querySelector('#r-settings').click()")
        pg.wait_for_timeout(300)
        pg.evaluate("()=>document.querySelector('#anim button[data-v=\"shade\"]').click()")
        pg.wait_for_timeout(300)
        pg.evaluate("()=>document.querySelector('#r-right-close').click()")
        pg.wait_for_timeout(400)
        fwd = pg.evaluate("""()=>{const R=window.Zhijian.Reader; R.next();
          const s=document.querySelector('.rd-turn-shade'); if(!s) return {has:false};
          const a=s.getAnimations().find(x=>/rd-shade/.test(x.animationName));
          a.pause(); a.currentTime=150;
          const cs=getComputedStyle(s);
          return {has:true, name:a.animationName, dir:s.dataset.dir,
                  op:+cs.opacity, pe:cs.pointerEvents, w:cs.width}}""")
        c.eq('翻影有暗带', fwd.get('has'), True)
        c.eq('往前翻用 rd-shade-fwd', fwd.get('name'), 'rd-shade-fwd')
        c.eq('方向标记为 fwd', fwd.get('dir'), 'fwd')
        c('暗带中段够浓但不挡字', 0.5 < fwd.get('op', 0) <= 1)
        c.eq('暗带不吃点击', fwd.get('pe'), 'none')
        pg.wait_for_timeout(500)
        back = pg.evaluate("""()=>{const R=window.Zhijian.Reader; R.prev();
          const s=document.querySelector('.rd-turn-shade');
          const a=s.getAnimations().find(x=>/rd-shade/.test(x.animationName));
          return {name:a.animationName, dir:s.dataset.dir}}""")
        c.eq('往回翻用 rd-shade-back', back.get('name'), 'rd-shade-back')
        c.eq('方向标记为 back', back.get('dir'), 'back')
        pg.wait_for_timeout(600)
        c.eq('暗带走完后不会留在画面上', pg.evaluate(
            "()=>getComputedStyle(document.querySelector('.rd-turn-shade')).opacity"), '0')

        # ---------- 跳转（目录/书签）不该放动画 ----------
        jumped = pg.evaluate("""()=>{const R=window.Zhijian.Reader; R.jump(0, {instant:true});
          const s=document.querySelector('.rd-turn-shade');
          return s ? s.getAnimations().filter(a=>/rd-shade/.test(a.animationName)).length : 0}""")
        c.eq('瞬时跳转不放翻影', jumped, 0)

        # ---------- 换类型时把中间态清干净 ----------
        pg.evaluate("""()=>{const f=document.querySelector('#r-flow'); f.style.opacity='0';
          window.Zhijian.Reader.next();}""")
        pg.wait_for_timeout(60)
        pg.evaluate("()=>document.querySelector('#r-settings').click()")
        pg.wait_for_timeout(400)
        pg.evaluate("()=>document.querySelector('#anim button[data-v=\"slide\"]').click()")
        pg.wait_for_timeout(400)
        c.eq('换类型后透明底被清掉', pg.evaluate("()=>document.querySelector('#r-flow').style.opacity"), '')

        # ---------- 平移仍然能翻 ----------
        pg.evaluate("()=>document.querySelector('#r-right-close').click()")
        pg.wait_for_timeout(400)
        p0 = pageno(pg)
        pg.evaluate("()=>window.Zhijian.Reader.next()")
        pg.wait_for_timeout(500)
        c.eq('平移翻页：页码前进一页', pageno(pg) != p0, True)
        c.eq('平移翻页后仍不透明', pg.evaluate("()=>getComputedStyle(document.querySelector('#r-flow')).opacity"), '1')

        c.eq('pageerror 为 0', len(pg.errs), 0)
        c.eq('外部请求为 0', len(pg.ext), 0)
        return c.finish()


if __name__ == '__main__':
    sys.exit(main())
