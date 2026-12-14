from browser_support import qa_browser, visit

with qa_browser() as (browser, base):
    for w,h in [(390,844),(1440,900)]:
        page = browser.new_page(viewport={'width':w,'height':h})
        errors=[]
        page.on('pageerror',lambda e: errors.append(str(e)))
        visit(page, base + "access.html")
        page.locator('#permissions .line').first.wait_for()
        page.locator('#register').click()
        assert page.locator('#state').inner_text()=='Ожидает подтверждения'
        page.locator('#approve').click()
        assert page.locator('#state').inner_text()=='Ожидает подтверждения'
        page.select_option('#actor','moderator')
        page.locator('#approve').click()
        assert page.locator('#state').inner_text()=='Участник допущен'
        page.select_option('#actor','owner')
        page.locator('#graduate').click()
        assert page.locator('#state').inner_text()=='Доступ закрыт'
        page.locator('#reset').click()
        assert page.locator('#state').inner_text()=='Не подана'
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
        assert not errors,errors
        print(f'PASS access HTTP {w}px')
        page.close()
