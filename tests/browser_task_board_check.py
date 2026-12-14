from browser_support import qa_browser, visit

with qa_browser() as (browser, base):
    for width in [390,1440]:
        page=browser.new_page(viewport={'width':width,'height':900})
        errors=[];page.on('pageerror',lambda e: errors.append(str(e)))
        visit(page, base + "task-board.html")
        page.locator('#actor').select_option('a')
        page.get_by_role('button',name='Принять',exact=True).click()
        page.get_by_role('button',name='На проверку',exact=True).click()
        page.locator('#actor').select_option('b')
        page.get_by_role('button',name='Принять',exact=True).click()
        page.get_by_role('button',name='На проверку',exact=True).click()
        page.locator('#actor').select_option('owner')
        page.get_by_role('button',name='Одобрить',exact=True).click()
        assert page.locator('.board-column').filter(has=page.get_by_role('heading',name='Выполнена 1')).count()==1
        page.locator('#actor').select_option('external')
        assert page.get_by_role('heading',name='Доступ ограничен').count()==1
        page.locator('#actor').select_option('owner')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
        assert not errors,errors
        print(f'PASS task board HTTP {width}px')
        page.close()
