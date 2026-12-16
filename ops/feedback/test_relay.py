import tempfile,uuid,unittest,sqlite3
from pathlib import Path
from unittest.mock import patch
from contextlib import closing
import server as s

class Feedback(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        s.DB=Path(tmp.name)/'test.db'
        s.initialize()
        self.item=dict(id=str(uuid.uuid4()),message='第一行\nBcc: nobody@example.invalid')
    def test_duplicate(self):
        for _ in range(2):
            self.assertEqual(s.accept(self.item)[0],202)
        self.assertEqual(s.accept(dict(self.item,message='changed'))[0],409)
        with closing(sqlite3.connect(s.DB)) as db:
            self.assertEqual(db.execute('select count(*) from queue').fetchone()[0],1)
    def test_mail_fixed_recipient(self):
        s.accept(self.item)
        with patch.object(s.smtplib,'SMTP_SSL') as mock:
            smtp=mock.return_value
            smtp.send_message.return_value={}
            s.tick(dict(user='test@example.invalid',password='fixture',host='localhost',port=465))
            mail=smtp.send_message.call_args.args[0]
            self.assertEqual(mail['To'],s.TO)
            self.assertIsNone(mail['Bcc'])
            self.assertEqual(mail.get_content().strip(),self.item['message'])
            s.tick(dict(port=465))
            self.assertEqual(smtp.send_message.call_count,1)
        self.assertEqual(s.accept(self.item)[0],200)
        with closing(sqlite3.connect(s.DB)) as db:
            self.assertIsNone(db.execute('SELECT body FROM queue').fetchone()[0])
    def test_invalid(self):
        for m in ['',' ','a'*3001,None]:
            with self.assertRaises(ValueError):s.accept(dict(self.item,message=m))
        with self.assertRaises(ValueError):s.accept(dict(self.item,to='any'))
    def test_offline(self):
        s.accept(self.item)
        s.tick(None)
        s.tick({'host':'test'},lambda *a:1/0)
        self.assertEqual(s.accept(self.item)[1]['status'],'queued')
    def test_limit(self):
        for _ in range(60):s.accept(dict(self.item,id=str(uuid.uuid4())))
        self.assertEqual(s.accept(self.item)[0],429)
