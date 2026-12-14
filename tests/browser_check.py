import json
from pathlib import Path
from browser_support import qa_browser, visit

with qa_browser() as (browser, base):
    Path("test-results").mkdir(exist_ok=True)
    ctx=browser.new_context(viewport={'width':1440,'height':900})
    page=ctx.new_page(); errors=[]
    page.on('pageerror',lambda error: errors.append(str(error)))
    visit(page, base); page.wait_for_selector('h1')
    page.screenshot(path='test-results/brief-desktop.png',full_page=True)
    results=[]
    def nav(name):
        page.locator('#nav').get_by_role('button',name=name,exact=True).click()
    for name in ['Задачи','Чаты','Проекты','Календарь','Школы','Документы','Объявления','Консультации','Сообщество','Аналитика','Управление','Главная']:
        nav(name); assert page.locator('h1').count()==1; results.append('Раздел '+name)
    nav('Задачи'); page.get_by_placeholder('Название задачи').fill('Тестовая задача'); page.get_by_role('button',name='Добавить',exact=True).click(); assert page.get_by_text('Тестовая задача',exact=True).is_visible()
    card=page.locator('.card').filter(has=page.get_by_role('heading',name='Тестовая задача',exact=True)); card.get_by_role('button',name='В работе',exact=True).click(); card.get_by_role('button',name='На проверке',exact=True).click(); card.get_by_role('button',name='Выполнена',exact=True).click(); assert card.get_by_text('Выполнена',exact=False).is_visible(); results.append('Создание и согласование задачи')
    nav('Консультации'); page.get_by_placeholder('Название',exact=True).fill('Тестовая консультация'); page.locator('input[type=date]').fill('2026-12-15'); page.get_by_role('button',name='Добавить',exact=True).click(); nav('Объявления'); assert page.get_by_text('Консультация: Тестовая консультация 2026-12-15').is_visible(); results.append('Консультация создает объявление')
    nav('Чаты'); page.get_by_placeholder('Сообщение').fill('Тестовое сообщение'); page.get_by_role('button',name='Отправить').click(); assert page.get_by_text('Тестовое сообщение',exact=True).is_visible(); results.append('Локальное сообщение')
    page.evaluate("Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise((_, reject) => setTimeout(() => reject(Error('SW timeout')), 12000))])"); page.reload(); page.wait_for_selector('h1'); nav('Задачи'); assert page.get_by_text('Тестовая задача',exact=True).is_visible(); results.append('Сохранение после перезагрузки')
    ctx.set_offline(True); page.reload(); page.wait_for_selector('h1'); nav('Задачи'); assert page.get_by_text('Тестовая задача',exact=True).is_visible(); results.append('Офлайн после первичного кеширования')
    ctx.set_offline(False)
    for width in [320, 390, 768, 1024, 1440]:
        screen = browser.new_page(viewport={"width": width, "height": 900})
        visit(screen, base)
        screen.wait_for_selector("h1")
        actual = screen.evaluate("document.documentElement.scrollWidth")
        assert actual <= width, (width, actual)
        if width <= 700:
            bar = screen.locator("#nav")
            visible = bar.locator("button:visible").all_text_contents()
            assert visible == ["Главная", "Чаты", "Задачи", "Календарь", "Проекты"], visible
            assert bar.bounding_box()["y"] > 780
            screen.get_by_role("button", name="Меню", exact=True).click()
            screen.get_by_role("button", name="Школы", exact=True).click()
            assert screen.locator("h1").inner_text() == "Школы Алтайского края"
            assert not screen.locator("#more-nav").is_visible()
            bar.get_by_role("button", name="Главная", exact=True).click()
            assert screen.locator("h1").inner_text() == "Мой БРИФ"
        screen.close()
    mobile=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
    mp=mobile.new_page(); mp.on('pageerror',lambda error:errors.append(str(error))); visit(mp, base); mp.wait_for_selector('h1'); mp.screenshot(path='test-results/brief-mobile.png',full_page=False); assert mp.evaluate('document.documentElement.scrollWidth <= 390 && window.innerWidth === 390'); results.append('Мобильная ширина 390 px без горизонтального переполнения страницы')
    assert not errors, errors
    print(json.dumps({'passed':len(results),'checks':results,'page_errors':errors},ensure_ascii=False,indent=2))
