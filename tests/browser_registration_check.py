from io import BytesIO

import cv2
import numpy as np
from PIL import Image

from browser_support import qa_browser, visit

with qa_browser() as (browser, base):
    for w, h in [(390, 844), (1440, 900)]:
        page = browser.new_page(viewport={"width": w, "height": h})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        requests = []
        page.on("request", lambda r: requests.append(r.url))
        visit(page, base + "registration.html")
        page.get_by_role('button',name='Подать тестовую заявку').click()
        page.get_by_role('button',name='Управление',exact=True).click()
        assert 'Нет полномочий' in page.locator('#stage').inner_text()
        page.locator('select').first.select_option('moderator')
        page.locator('.member-row').filter(has_text='Участник В').get_by_role('button',name='Одобрить').click()
        assert 'Допущен' in page.locator('.member-row').filter(has_text='Участник В').inner_text()
        page.locator('select').first.select_option('owner')
        page.locator('.member-row').filter(has_text='Участник В').get_by_role('button',name='Руководитель УРА').click()
        assert 'Руководитель' in page.locator('.member-row').filter(has_text='Участник В').inner_text()
        page.locator('.member-row').filter(has_text='Участник В').get_by_role('button',name='Выпуск').click()
        assert 'Выпускник' in page.locator('.member-row').filter(has_text='Участник В').inner_text()
        page.get_by_role('button',name='Приглашения',exact=True).click()
        page.get_by_role('button',name='Создать демо QR').click()
        im=np.array(Image.open(BytesIO(page.locator('canvas').screenshot())).convert('RGB'))
        data,_,_=cv2.QRCodeDetector().detectAndDecode(im)
        assert data=='https://brief-qa.vercel.app/registration.html#demo=1',data
        page.get_by_role('button',name='Отозвать').click()
        assert page.locator('canvas').count()==0
        page.locator('select').first.select_option('external')
        assert 'Нет полномочий' in page.locator('#stage').inner_text()
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
        assert not any("registration-live" in u or "/api/auth/" in u for u in requests)
        assert not errors, errors
        print(f'PASS registration QA HTTP, QR decode, role checks {w}px')
        page.close()
