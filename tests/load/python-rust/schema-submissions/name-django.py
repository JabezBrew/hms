from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("laboratory", "0011_lab_search_trigram_indexes")]

    operations = [
        migrations.AddConstraint(
            model_name="labtestcatalog",
            constraint=models.CheckConstraint(
                name="lab_catalog_name_has_content",
                check=models.Q(name__regex="[^ \t\r\n]"),
            ),
        ),
    ]
