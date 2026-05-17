from django.urls import path, include

urlpatterns = [
    # REST API routes from beamforming_sim
    path('api/', include('simulator.urls')),

    # radar_project had no HTTP routes — add radar HTTP views here if needed
    # path('radar/', include('radar.urls')),
]