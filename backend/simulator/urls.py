from django.urls import path
from . import views

urlpatterns = [
    path('simulate/', views.simulate, name='simulate'),
    path('presets/', views.get_presets, name='presets'),
    path('ultrasound/phantom/', views.ultrasound_phantom, name='ultrasound_phantom'),
    path('ultrasound/simulate/', views.ultrasound_simulate, name='ultrasound_simulate'),
]
